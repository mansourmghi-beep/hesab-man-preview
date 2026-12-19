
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

  select * into v_payment
  from public.payments
  where id=p_payment_id and store_id=p_store_id and deleted_at is null
  for update;
  if not found or v_payment.method <> 'cheque' or v_payment.is_cleared then
    raise exception 'pending_cheque_payment_required';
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
  ) then
    raise exception 'check_invoice_not_allocated_to_payment';
  end if;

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

create or replace function public.create_check(
  p_store_id uuid,
  p_payment_id uuid,
  p_invoice_id uuid default null,
  p_serial_number text default null,
  p_bank_name text default null,
  p_branch_name text default null,
  p_amount_toman bigint default null,
  p_due_date date default null,
  p_notes text default null,
  p_device_id uuid default null,
  p_idempotency_key uuid default null
)
returns uuid
language sql
security invoker
set search_path = ''
as $$
  select private.create_check_core(
    p_store_id,p_payment_id,p_invoice_id,p_serial_number,p_bank_name,p_branch_name,
    p_amount_toman,p_due_date,p_notes,p_device_id,p_idempotency_key
  );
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
  if p_new_status='cleared' then
    v_time := coalesce(p_cleared_at,now());
  else
    v_time := null;
  end if;

  update public.checks
  set status=p_new_status, cleared_at=v_time, updated_at=now()
  where id=p_check_id;

  insert into public.audit_logs(store_id,actor_user_id,action,entity_table,entity_id,before_data,after_data)
  values(v_check.store_id,(select auth.uid()),'status_change','checks',p_check_id,
    jsonb_build_object('status',v_check.status),
    jsonb_build_object('status',p_new_status,'cleared_at',v_time,'payment_id',v_check.payment_id));

  return jsonb_build_object('check_id',p_check_id,'status',p_new_status,'cleared_at',v_time);
end;
$$;

create or replace function public.transition_check(
  p_check_id uuid,
  p_new_status text,
  p_cleared_at timestamptz default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.transition_check_core(p_check_id,p_new_status,p_cleared_at);
$$;

revoke all on function private.create_check_core(uuid,uuid,uuid,text,text,text,bigint,date,text,uuid,uuid) from public,anon;
revoke all on function private.transition_check_core(uuid,text,timestamptz) from public,anon;
grant usage on schema private to authenticated;
grant execute on function private.create_check_core(uuid,uuid,uuid,text,text,text,bigint,date,text,uuid,uuid) to authenticated;
grant execute on function private.transition_check_core(uuid,text,timestamptz) to authenticated;

grant execute on function public.create_check(uuid,uuid,uuid,text,text,text,bigint,date,text,uuid,uuid) to authenticated;
grant execute on function public.transition_check(uuid,text,timestamptz) to authenticated;

revoke insert,update,delete on public.checks from authenticated;
