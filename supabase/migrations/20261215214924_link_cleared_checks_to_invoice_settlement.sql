
create unique index if not exists checks_one_per_payment
  on public.checks(payment_id) where payment_id is not null;

create or replace function private.create_check_core(
  p_store_id uuid,
  p_payment_id uuid,
  p_invoice_id uuid,
  p_serial_number text,
  p_bank_name text,
  p_branch_name text,
  p_amount_toman bigint,
  p_due_date date,
  p_notes text,
  p_device_id uuid,
  p_idempotency_key uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment public.payments%rowtype;
  v_direction text;
  v_check_id uuid;
begin
  if not private.has_store_role(p_store_id,array['owner','admin','manager','cashier']::text[]) then
    raise exception 'not_authorized';
  end if;
  if p_amount_toman is null or p_amount_toman <= 0 or p_due_date is null then
    raise exception 'invalid_check_details';
  end if;
  if p_idempotency_key is not null then
    select id into v_check_id from public.checks
    where store_id=p_store_id and idempotency_key=p_idempotency_key;
    if found then return v_check_id; end if;
  end if;

  select * into v_payment from public.payments
  where id=p_payment_id and store_id=p_store_id and deleted_at is null
  for update;
  if not found or v_payment.method <> 'cheque' or v_payment.is_cleared then
    raise exception 'pending_cheque_payment_required';
  end if;
  if p_amount_toman <> v_payment.amount_toman then
    raise exception 'check_amount_must_match_payment';
  end if;

  v_direction := case
    when v_payment.payment_kind in ('receipt','debt_collection','refund_in') then 'received'
    when v_payment.payment_kind in ('supplier_payment','refund_out','expense_payment','staff_payment') then 'issued'
    else null
  end;
  if v_direction is null then raise exception 'unsupported_cheque_payment_kind'; end if;

  if p_invoice_id is not null and not exists (
    select 1 from public.payment_allocations
    where store_id=p_store_id and payment_id=p_payment_id and invoice_id=p_invoice_id
  ) then raise exception 'check_invoice_not_allocated_to_payment'; end if;

  if p_device_id is not null and not exists (
    select 1 from public.devices where store_id=p_store_id and id=p_device_id
  ) then raise exception 'invalid_device'; end if;

  insert into public.checks(
    store_id,payment_id,invoice_id,check_direction,serial_number,bank_name,
    branch_name,amount_toman,due_date,status,notes,device_id,idempotency_key
  ) values (
    p_store_id,p_payment_id,p_invoice_id,v_direction,p_serial_number,p_bank_name,
    p_branch_name,p_amount_toman,p_due_date,'pending',p_notes,p_device_id,p_idempotency_key
  ) returning id into v_check_id;

  insert into public.audit_logs(store_id,actor_user_id,action,entity_table,entity_id,after_data)
  values(p_store_id,(select auth.uid()),'create','checks',v_check_id,
    jsonb_build_object('payment_id',p_payment_id,'direction',v_direction,'amount_toman',p_amount_toman,'due_date',p_due_date));
  return v_check_id;
end;
$$;

create or replace function private.record_invoice_payment_core(
  p_invoice_id uuid,
  p_kind text,
  p_method text,
  p_amount_toman bigint,
  p_paid_at timestamptz default now(),
  p_is_cleared boolean default true,
  p_reference_number text default null,
  p_notes text default null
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
  where pa.store_id=v_invoice.store_id and pa.invoice_id=p_invoice_id;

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
  p_check_id uuid,
  p_new_status text,
  p_cleared_at timestamptz default null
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
  v_cleared bigint;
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

  if p_new_status='cleared' and v_check.payment_id is not null then
    for v_invoice in
      select distinct i.id,i.store_id,i.total_toman
      from public.payment_allocations pa
      join public.invoices i on i.id=pa.invoice_id and i.store_id=pa.store_id
      where pa.payment_id=v_check.payment_id and pa.store_id=v_check.store_id
    loop
      select coalesce(sum(pa.amount_toman) filter (
        where p.is_cleared or exists (
          select 1 from public.checks c
          where c.payment_id=p.id and c.store_id=p.store_id and c.status='cleared'
        )
      ),0)::bigint
      into v_cleared
      from public.payment_allocations pa
      join public.payments p on p.id=pa.payment_id and p.store_id=pa.store_id
      where pa.invoice_id=v_invoice.id and pa.store_id=v_invoice.store_id and p.deleted_at is null;

      update public.invoices
      set status=case when v_cleared>=total_toman then 'settled'
                      when v_cleared>0 then 'partially_paid' else 'posted' end,
          updated_at=now(),revision=revision+1
      where id=v_invoice.id;
    end loop;
  end if;

  insert into public.audit_logs(store_id,actor_user_id,action,entity_table,entity_id,before_data,after_data)
  values(v_check.store_id,(select auth.uid()),'status_change','checks',p_check_id,
    jsonb_build_object('status',v_check.status),
    jsonb_build_object('status',p_new_status,'cleared_at',v_time,'payment_id',v_check.payment_id));

  return jsonb_build_object('check_id',p_check_id,'status',p_new_status,'cleared_at',v_time);
end;
$$;
