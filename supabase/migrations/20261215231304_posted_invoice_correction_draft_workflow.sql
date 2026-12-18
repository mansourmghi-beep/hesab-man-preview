
alter table public.invoices
  add column if not exists corrects_invoice_id uuid;

alter table public.invoices
  add constraint invoices_store_corrects_invoice_fkey
  foreign key (store_id, corrects_invoice_id)
  references public.invoices(store_id, id)
  on delete restrict;

create index if not exists invoices_corrects_invoice_idx
  on public.invoices(store_id, corrects_invoice_id)
  where corrects_invoice_id is not null;

create unique index if not exists invoices_one_active_correction_per_source
  on public.invoices(store_id, corrects_invoice_id)
  where corrects_invoice_id is not null
    and status <> 'cancelled'
    and deleted_at is null;

create or replace function private.guard_invoice_correction_link()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_source public.invoices%rowtype;
begin
  if tg_op = 'UPDATE' then
    if new.corrects_invoice_id is distinct from old.corrects_invoice_id then
      raise exception 'invoice_correction_link_is_immutable' using errcode='55000';
    end if;
    return new;
  end if;

  if new.corrects_invoice_id is not null then
    select * into v_source
    from public.invoices
    where id=new.corrects_invoice_id
      and store_id=new.store_id
      and deleted_at is null
    for key share;

    if not found or v_source.status <> 'cancelled' then
      raise exception 'correction_source_must_be_cancelled_invoice' using errcode='22023';
    end if;
    if v_source.invoice_kind <> new.invoice_kind then
      raise exception 'correction_invoice_kind_mismatch' using errcode='22023';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists guard_invoice_correction_link on public.invoices;
create trigger guard_invoice_correction_link
before insert or update of corrects_invoice_id on public.invoices
for each row execute function private.guard_invoice_correction_link();

create or replace function private.create_invoice_correction_draft_core(
  p_cancelled_invoice_id uuid,
  p_device_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.invoices%rowtype;
  v_new_id uuid := gen_random_uuid();
  v_new_number text;
  v_new_year integer;
  v_item_count integer := 0;
begin
  select * into v_source
  from public.invoices
  where id=p_cancelled_invoice_id and deleted_at is null
  for update;

  if not found then raise exception 'invoice_not_found'; end if;

  if not private.has_store_role(v_source.store_id,array['owner','admin','manager']::text[]) then
    raise exception 'not_authorized';
  end if;

  if v_source.status <> 'cancelled' then
    raise exception 'correction_source_must_be_cancelled';
  end if;

  if p_device_id is not null and not exists (
    select 1 from public.devices d
    where d.id=p_device_id and d.store_id=v_source.store_id
      and d.user_id=(select auth.uid()) and d.deleted_at is null
  ) then
    raise exception 'device_not_owned_by_current_user';
  end if;

  if exists (
    select 1 from public.invoices c
    where c.store_id=v_source.store_id
      and c.corrects_invoice_id=p_cancelled_invoice_id
      and c.status <> 'cancelled'
      and c.deleted_at is null
  ) then
    raise exception 'active_correction_already_exists';
  end if;

  if not exists (
    select 1 from public.invoice_items ii
    where ii.store_id=v_source.store_id
      and ii.invoice_id=v_source.id and ii.deleted_at is null
  ) then
    raise exception 'source_invoice_has_no_items';
  end if;

  -- The replacement is dated now so it receives a fresh number in the current year.
  v_new_year := extract(year from now())::integer;
  v_new_number := public.allocate_invoice_number(v_source.store_id,v_source.invoice_kind,v_new_year);

  insert into public.invoices(
    id,store_id,invoice_kind,internal_number,external_number,
    original_invoice_id,corrects_invoice_id,supplier_id,
    counterparty_name_snapshot,counterparty_phone_snapshot,
    issued_at,due_at,subtotal_toman,discount_toman,total_toman,
    notes,status,revision,device_id,idempotency_key,created_by
  )
  values(
    v_new_id,v_source.store_id,v_source.invoice_kind,v_new_number,v_source.external_number,
    v_source.original_invoice_id,v_source.id,v_source.supplier_id,
    v_source.counterparty_name_snapshot,v_source.counterparty_phone_snapshot,
    now(),v_source.due_at,v_source.subtotal_toman,v_source.discount_toman,v_source.total_toman,
    v_source.notes,'draft',1,p_device_id,gen_random_uuid(),(select auth.uid())
  );

  insert into public.invoice_items(
    id,store_id,invoice_id,product_id,product_name_snapshot,sku_snapshot,
    quantity,unit_name_snapshot,unit_price_toman,unit_cost_toman,
    line_discount_toman,line_total_toman,revision
  )
  select
    gen_random_uuid(),ii.store_id,v_new_id,ii.product_id,ii.product_name_snapshot,ii.sku_snapshot,
    ii.quantity,ii.unit_name_snapshot,ii.unit_price_toman,ii.unit_cost_toman,
    ii.line_discount_toman,ii.line_total_toman,1
  from public.invoice_items ii
  where ii.store_id=v_source.store_id
    and ii.invoice_id=v_source.id
    and ii.deleted_at is null;

  get diagnostics v_item_count = row_count;

  insert into public.audit_logs(
    store_id,actor_user_id,device_id,action,entity_table,entity_id,before_data,after_data
  )
  values(
    v_source.store_id,(select auth.uid()),p_device_id,
    'create_correction_draft','invoices',v_new_id,
    jsonb_build_object('corrects_invoice_id',v_source.id,'source_status',v_source.status),
    jsonb_build_object('invoice_id',v_new_id,'internal_number',v_new_number,
      'invoice_kind',v_source.invoice_kind,'status','draft','copied_items',v_item_count)
  );

  return jsonb_build_object(
    'invoice_id',v_new_id,
    'corrects_invoice_id',v_source.id,
    'internal_number',v_new_number,
    'status','draft',
    'copied_items',v_item_count
  );
end;
$$;

create or replace function public.create_invoice_correction_draft(
  p_cancelled_invoice_id uuid,
  p_device_id uuid default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.create_invoice_correction_draft_core(p_cancelled_invoice_id,p_device_id);
$$;

revoke all on function private.create_invoice_correction_draft_core(uuid,uuid) from public, anon, authenticated;
grant execute on function private.create_invoice_correction_draft_core(uuid,uuid) to authenticated;
revoke all on function public.create_invoice_correction_draft(uuid,uuid) from public, anon;
grant execute on function public.create_invoice_correction_draft(uuid,uuid) to authenticated;
