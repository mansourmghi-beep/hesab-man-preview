
create or replace function private.guard_invoice_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op='INSERT' then
    if new.status <> 'draft' then raise exception 'invoice_must_start_as_draft'; end if;
    return new;
  end if;
  if tg_op='DELETE' then
    if old.status <> 'draft' then raise exception 'posted_invoice_is_immutable_use_reversal'; end if;
    return old;
  end if;

  if old.status <> 'draft' then
    if old.status in ('posted','partially_paid','settled')
       and new.status='cancelled'
       and current_setting('app.allow_invoice_cancel',true)='on'
       and (to_jsonb(new) - 'status' - 'updated_at' - 'revision')
           is not distinct from
           (to_jsonb(old) - 'status' - 'updated_at' - 'revision') then
      return new;
    end if;
    raise exception 'posted_invoice_is_immutable_use_reversal';
  end if;
  if new.status not in ('draft','posted') then
    raise exception 'invalid_invoice_status_transition';
  end if;
  return new;
end;
$$;

create or replace function private.cancel_unpaid_posted_invoice_core(p_invoice_id uuid,p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices%rowtype;
  v_movement record;
  v_stock numeric(18,3);
  v_count integer := 0;
begin
  select * into v_invoice from public.invoices
  where id=p_invoice_id and deleted_at is null
  for update;
  if not found then raise exception 'invoice_not_found'; end if;

  if not private.has_store_role(v_invoice.store_id,array['owner','admin','manager']::text[]) then
    raise exception 'not_authorized';
  end if;
  if v_invoice.status not in ('posted','partially_paid','settled') then
    raise exception 'invoice_not_in_cancellable_state';
  end if;
  if exists (
    select 1 from public.payment_allocations
    where store_id=v_invoice.store_id and invoice_id=p_invoice_id
  ) then
    raise exception 'invoice_has_payments_use_payment_reversal_first';
  end if;
  if exists (
    select 1 from public.invoices
    where store_id=v_invoice.store_id and original_invoice_id=p_invoice_id
      and invoice_kind in ('sale_return','purchase_return')
      and status in ('posted','partially_paid','settled') and deleted_at is null
  ) then
    raise exception 'invoice_has_returns_cannot_cancel';
  end if;
  if exists (
    select 1 from public.stock_movements
    where store_id=v_invoice.store_id and source_type='invoice_reversal'
      and source_id=p_invoice_id
  ) then
    raise exception 'invoice_already_reversed';
  end if;

  for v_movement in
    select sm.product_id, sum(sm.quantity_delta) as original_delta,
           min(sm.unit_cost_toman) as unit_cost
    from public.stock_movements sm
    where sm.store_id=v_invoice.store_id
      and sm.source_type='invoice' and sm.source_id=p_invoice_id
      and sm.deleted_at is null
    group by sm.product_id
    order by sm.product_id
  loop
    select coalesce(sum(quantity_delta),0)
      into v_stock
    from public.stock_movements
    where store_id=v_invoice.store_id and product_id=v_movement.product_id
      and deleted_at is null;
    if v_stock - v_movement.original_delta < 0 then
      raise exception 'cancellation_would_make_negative_stock_for_product %',v_movement.product_id;
    end if;
  end loop;

  for v_movement in
    select sm.product_id, sum(sm.quantity_delta) as original_delta,
           min(sm.unit_cost_toman) as unit_cost
    from public.stock_movements sm
    where sm.store_id=v_invoice.store_id
      and sm.source_type='invoice' and sm.source_id=p_invoice_id
      and sm.deleted_at is null
    group by sm.product_id
    order by sm.product_id
  loop
    if v_movement.original_delta <> 0 then
      insert into public.stock_movements(
        store_id,product_id,movement_type,quantity_delta,unit_cost_toman,
        source_type,source_id,occurred_at,created_by,notes
      ) values (
        v_invoice.store_id,v_movement.product_id,'reversal',
        -v_movement.original_delta,v_movement.unit_cost,
        'invoice_reversal',p_invoice_id,now(),(select auth.uid()),
        coalesce(nullif(p_reason,''),'لغو فاکتور ثبت‌شده')
      );
      v_count := v_count+1;
    end if;
  end loop;

  perform set_config('app.allow_invoice_cancel','on',true);
  update public.invoices
  set status='cancelled',updated_at=now(),revision=revision+1
  where id=p_invoice_id;

  insert into public.audit_logs(store_id,actor_user_id,action,entity_table,entity_id,before_data,after_data)
  values(v_invoice.store_id,(select auth.uid()),'cancel_with_stock_reversal','invoices',p_invoice_id,
    jsonb_build_object('status',v_invoice.status),
    jsonb_build_object('status','cancelled','reason',p_reason,'reversal_movements',v_count));

  return jsonb_build_object('invoice_id',p_invoice_id,'status','cancelled','reversal_movements',v_count);
end;
$$;

create or replace function public.cancel_unpaid_posted_invoice(p_invoice_id uuid,p_reason text default null)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.cancel_unpaid_posted_invoice_core(p_invoice_id,p_reason);
$$;

revoke all on function private.cancel_unpaid_posted_invoice_core(uuid,text) from public,anon;
grant usage on schema private to authenticated;
grant execute on function private.cancel_unpaid_posted_invoice_core(uuid,text) to authenticated;
grant execute on function public.cancel_unpaid_posted_invoice(uuid,text) to authenticated;
