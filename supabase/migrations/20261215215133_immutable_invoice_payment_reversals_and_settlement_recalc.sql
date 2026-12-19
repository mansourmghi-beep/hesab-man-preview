
alter table public.payments
  add column if not exists reversal_of_payment_id uuid,
  add column if not exists reversal_reason text;

alter table public.payments
  add constraint payments_reversal_same_store_fk
  foreign key (store_id,reversal_of_payment_id)
  references public.payments(store_id,id);

create unique index if not exists payments_one_reversal_per_original
  on public.payments(store_id,reversal_of_payment_id)
  where reversal_of_payment_id is not null;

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
    if old.status in ('posted','partially_paid','settled')
       and new.status in ('posted','partially_paid','settled')
       and current_setting('app.allow_invoice_settlement',true)='on'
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

create or replace function private.recalculate_invoice_settlement(p_invoice_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices%rowtype;
  v_cleared bigint;
begin
  select * into v_invoice from public.invoices
  where id=p_invoice_id and deleted_at is null for update;
  if not found or v_invoice.status not in ('posted','partially_paid','settled') then
    return;
  end if;

  select coalesce(sum(pa.amount_toman) filter (
    where p.is_cleared or exists (
      select 1 from public.checks c
      where c.payment_id=p.id and c.store_id=p.store_id and c.status='cleared'
    )
  ),0)::bigint
  into v_cleared
  from public.payment_allocations pa
  join public.payments p on p.id=pa.payment_id and p.store_id=pa.store_id
  where pa.invoice_id=p_invoice_id and pa.store_id=v_invoice.store_id
    and p.deleted_at is null
    and not exists (
      select 1 from public.payments rv
      where rv.store_id=p.store_id and rv.reversal_of_payment_id=p.id
        and rv.deleted_at is null
    );

  perform set_config('app.allow_invoice_settlement','on',true);
  update public.invoices
  set status=case when v_cleared>=total_toman then 'settled'
                  when v_cleared>0 then 'partially_paid' else 'posted' end,
      updated_at=now(),revision=revision+1
  where id=p_invoice_id;
end;
$$;

create or replace function private.record_invoice_payment_core(
  p_invoice_id uuid,p_kind text,p_method text,p_amount_toman bigint,
  p_paid_at timestamptz default now(),p_is_cleared boolean default true,
  p_reference_number text default null,p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices%rowtype;
  v_allocated bigint;
  v_cleared bigint;
  v_payment_id uuid;
begin
  select * into v_invoice from public.invoices
  where id=p_invoice_id and deleted_at is null for update;
  if not found then raise exception 'invoice_not_found'; end if;
  if not private.has_store_role(v_invoice.store_id,array['owner','admin','manager','cashier']::text[]) then
    raise exception 'not_authorized';
  end if;
  if v_invoice.status not in ('posted','partially_paid','settled') then raise exception 'invoice_not_posted'; end if;
  if p_amount_toman is null or p_amount_toman<=0 then raise exception 'invalid_amount'; end if;
  if not ((v_invoice.invoice_kind='sale' and p_kind in ('receipt','debt_collection'))
    or (v_invoice.invoice_kind='purchase' and p_kind='supplier_payment')
    or (v_invoice.invoice_kind='sale_return' and p_kind='refund_out')
    or (v_invoice.invoice_kind='purchase_return' and p_kind='refund_in')) then
    raise exception 'payment_kind_invoice_mismatch';
  end if;
  if p_method not in ('cash','card','transfer','cheque','other') then raise exception 'invalid_payment_method'; end if;
  if p_method<>'cheque' and not p_is_cleared then raise exception 'only_cheques_can_be_pending'; end if;

  select coalesce(sum(pa.amount_toman),0)::bigint,
         coalesce(sum(pa.amount_toman) filter (
           where p.is_cleared or exists (
             select 1 from public.checks c
             where c.payment_id=p.id and c.store_id=p.store_id and c.status='cleared'
           )
         ),0)::bigint
  into v_allocated,v_cleared
  from public.payment_allocations pa
  join public.payments p on p.id=pa.payment_id and p.deleted_at is null
  where pa.store_id=v_invoice.store_id and pa.invoice_id=p_invoice_id
    and not exists (
      select 1 from public.payments rv
      where rv.store_id=p.store_id and rv.reversal_of_payment_id=p.id
        and rv.deleted_at is null
    );

  if v_allocated+p_amount_toman>v_invoice.total_toman then raise exception 'payment_exceeds_invoice_balance'; end if;

  insert into public.payments(
    store_id,payment_kind,method,amount_toman,paid_at,is_cleared,
    reference_number,counterparty_name_snapshot,notes,created_by
  ) values (
    v_invoice.store_id,p_kind,p_method,p_amount_toman,p_paid_at,p_is_cleared,
    p_reference_number,v_invoice.counterparty_name_snapshot,p_notes,(select auth.uid())
  ) returning id into v_payment_id;

  insert into public.payment_allocations(store_id,payment_id,invoice_id,amount_toman)
  values(v_invoice.store_id,v_payment_id,p_invoice_id,p_amount_toman);

  if p_is_cleared then v_cleared:=v_cleared+p_amount_toman; end if;
  perform set_config('app.allow_invoice_settlement','on',true);
  update public.invoices
  set status=case when v_cleared>=total_toman then 'settled'
                  when v_cleared>0 then 'partially_paid' else 'posted' end,
      updated_at=now(),revision=revision+1
  where id=p_invoice_id;

  insert into public.audit_logs(store_id,actor_user_id,action,entity_table,entity_id,after_data)
  values(v_invoice.store_id,(select auth.uid()),'payment','payments',v_payment_id,
    jsonb_build_object('invoice_id',p_invoice_id,'amount_toman',p_amount_toman,'method',p_method,'is_cleared',p_is_cleared));
  return v_payment_id;
end;
$$;

create or replace function private.transition_check_core(
  p_check_id uuid,p_new_status text,p_cleared_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_check public.checks%rowtype;
  v_time timestamptz;
  v_invoice record;
begin
  select * into v_check from public.checks
  where id=p_check_id and deleted_at is null for update;
  if not found then raise exception 'check_not_found'; end if;
  if not private.has_store_role(v_check.store_id,array['owner','admin','manager']::text[]) then
    raise exception 'not_authorized';
  end if;
  if v_check.status <> 'pending' or p_new_status not in ('cleared','bounced','returned','cancelled') then
    raise exception 'invalid_check_status_transition';
  end if;
  v_time := case when p_new_status='cleared' then coalesce(p_cleared_at,now()) else null end;

  update public.checks
  set status=p_new_status,cleared_at=v_time,updated_at=now()
  where id=p_check_id;

  if v_check.payment_id is not null then
    for v_invoice in
      select distinct pa.invoice_id
      from public.payment_allocations pa
      where pa.payment_id=v_check.payment_id and pa.store_id=v_check.store_id
    loop
      perform private.recalculate_invoice_settlement(v_invoice.invoice_id);
    end loop;
  end if;

  insert into public.audit_logs(store_id,actor_user_id,action,entity_table,entity_id,before_data,after_data)
  values(v_check.store_id,(select auth.uid()),'status_change','checks',p_check_id,
    jsonb_build_object('status',v_check.status),
    jsonb_build_object('status',p_new_status,'cleared_at',v_time,'payment_id',v_check.payment_id));

  return jsonb_build_object('check_id',p_check_id,'status',p_new_status,'cleared_at',v_time);
end;
$$;

create or replace function private.reverse_invoice_payment_core(p_payment_id uuid,p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment public.payments%rowtype;
  v_reversal_id uuid;
  v_invoice record;
  v_check_status text;
begin
  select * into v_payment from public.payments
  where id=p_payment_id and deleted_at is null
  for update;
  if not found then raise exception 'payment_not_found'; end if;
  if not private.has_store_role(v_payment.store_id,array['owner','admin','manager']::text[]) then
    raise exception 'not_authorized';
  end if;
  if v_payment.payment_kind='reversal' or v_payment.reversal_of_payment_id is not null then
    raise exception 'cannot_reverse_a_reversal';
  end if;
  if exists (
    select 1 from public.payments rv
    where rv.store_id=v_payment.store_id and rv.reversal_of_payment_id=p_payment_id
      and rv.deleted_at is null
  ) then raise exception 'payment_already_reversed'; end if;
  if v_payment.method='cheque' then
    select c.status into v_check_status
    from public.checks c where c.payment_id=p_payment_id and c.store_id=v_payment.store_id
      and c.deleted_at is null;
    if v_check_status is distinct from 'cleared' then
      raise exception 'cheque_must_be_cleared_before_reversal';
    end if;
  elsif not v_payment.is_cleared then
    raise exception 'payment_not_cleared';
  end if;

  insert into public.payments(
    store_id,payment_kind,method,amount_toman,paid_at,is_cleared,
    reference_number,counterparty_name_snapshot,notes,created_by,
    reversal_of_payment_id,reversal_reason
  ) values (
    v_payment.store_id,'reversal',v_payment.method,v_payment.amount_toman,
    now(),true,v_payment.reference_number,v_payment.counterparty_name_snapshot,
    'برگشت پرداخت: '||coalesce(nullif(p_reason,''),'بدون توضیح'),
    (select auth.uid()),p_payment_id,p_reason
  ) returning id into v_reversal_id;

  for v_invoice in
    select distinct invoice_id from public.payment_allocations
    where payment_id=p_payment_id and store_id=v_payment.store_id
  loop
    perform private.recalculate_invoice_settlement(v_invoice.invoice_id);
  end loop;

  insert into public.audit_logs(store_id,actor_user_id,action,entity_table,entity_id,before_data,after_data)
  values(v_payment.store_id,(select auth.uid()),'reverse_payment','payments',p_payment_id,
    jsonb_build_object('amount_toman',v_payment.amount_toman,'payment_kind',v_payment.payment_kind),
    jsonb_build_object('reversal_payment_id',v_reversal_id,'reason',p_reason));

  return jsonb_build_object('original_payment_id',p_payment_id,'reversal_payment_id',v_reversal_id,'status','reversed');
end;
$$;

create or replace function public.reverse_invoice_payment(p_payment_id uuid,p_reason text default null)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.reverse_invoice_payment_core(p_payment_id,p_reason);
$$;

revoke all on function private.recalculate_invoice_settlement(uuid) from public,anon;
revoke all on function private.reverse_invoice_payment_core(uuid,text) from public,anon;
grant usage on schema private to authenticated;
grant execute on function private.recalculate_invoice_settlement(uuid) to authenticated;
grant execute on function private.reverse_invoice_payment_core(uuid,text) to authenticated;
grant execute on function public.reverse_invoice_payment(uuid,text) to authenticated;
