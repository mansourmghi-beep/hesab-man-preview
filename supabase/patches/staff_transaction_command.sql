-- Staging-only schema patch for offline payroll obligation commands.
-- Applied directly to the isolated Hesab Man 21 test project.
-- Before provisioning another environment, convert this patch into a tracked
-- Supabase migration using the Supabase CLI migration workflow.

create or replace function private.apply_staff_transaction_command_core(p_inbox_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v public.sync_inbox%rowtype;
  v_actor uuid := auth.uid();
  x jsonb;
  v_staff public.staff%rowtype;
  v_existing public.staff_transactions%rowtype;
  v_amount bigint;
  v_occurred_at timestamptz;
  v_entry_type text;
begin
  if v_actor is null then
    raise exception 'authentication required' using errcode='28000';
  end if;
  select * into v from public.sync_inbox where id=p_inbox_id for update;
  if not found or v.status<>'queued' then
    raise exception 'only_queued_staff_transaction_commands_can_be_processed' using errcode='55000';
  end if;
  if v.entity_table<>'staff_transaction_commands' or v.operation<>'insert' or v.base_revision<>0
     or v.entity_id is distinct from v.idempotency_key then
    raise exception 'invalid_staff_transaction_command_envelope' using errcode='22023';
  end if;
  if not private.has_store_role(v.store_id,array['owner','admin','manager']::text[]) then
    raise exception 'manager_role_required_to_apply_payroll_commands' using errcode='42501';
  end if;

  x:=v.payload;
  if jsonb_typeof(x)<>'object'
     or x - array['id','store_id','staff_id','entry_type','amount_toman','occurred_at','note']::text[] <> '{}'::jsonb
     or not (x ?& array['id','store_id','staff_id','entry_type','amount_toman','occurred_at','note']) then
    raise exception 'invalid_staff_transaction_payload' using errcode='22023';
  end if;
  if (x->>'id')::uuid is distinct from v.entity_id
     or (x->>'store_id')::uuid is distinct from v.store_id then
    raise exception 'staff_transaction_identity_mismatch' using errcode='22023';
  end if;
  if not exists(
    select 1 from public.devices d
    where d.id=v.device_id and d.store_id=v.store_id
      and d.user_id=v.actor_user_id and d.deleted_at is null
  ) or v.actor_user_id is distinct from v_actor then
    raise exception 'staff_transaction_device_not_owned' using errcode='42501';
  end if;

  v_entry_type:=x->>'entry_type';
  if v_entry_type not in ('salary','commission','bonus','benefit','deduction') then
    raise exception 'invalid_staff_transaction_type' using errcode='22023';
  end if;
  v_amount:=(x->>'amount_toman')::bigint;
  v_occurred_at:=(x->>'occurred_at')::timestamptz;
  if v_amount is null or v_amount<=0 or v_occurred_at is null then
    raise exception 'invalid_staff_transaction_amount_or_date' using errcode='22023';
  end if;

  select * into v_staff
  from public.staff
  where id=(x->>'staff_id')::uuid and store_id=v.store_id
    and deleted_at is null and is_active
  for update;
  if not found then raise exception 'active_staff_not_found' using errcode='23503'; end if;

  select * into v_existing
  from public.staff_transactions
  where store_id=v.store_id
    and (id=v.entity_id or idempotency_key=v.idempotency_key)
  for update;
  if found then
    if v_existing.staff_id is distinct from v_staff.id
       or v_existing.entry_type is distinct from v_entry_type
       or v_existing.amount_toman is distinct from v_amount
       or v_existing.occurred_at is distinct from v_occurred_at
       or v_existing.note is distinct from x->>'note' then
      raise exception 'staff_transaction_idempotency_payload_mismatch' using errcode='23505';
    end if;
    update public.sync_inbox set status='applied',processed_at=now(),
      result=jsonb_build_object('status','already_recorded','staff_transaction_id',v_existing.id)
    where id=v.id;
    return jsonb_build_object('status','already_recorded','staff_transaction_id',v_existing.id);
  end if;

  insert into public.staff_transactions(
    id,store_id,staff_id,entry_type,amount_toman,occurred_at,note,
    device_id,idempotency_key,payment_id
  ) values (
    v.entity_id,v.store_id,v_staff.id,v_entry_type,v_amount,v_occurred_at,
    x->>'note',v.device_id,v.idempotency_key,null
  );

  insert into public.audit_logs(
    store_id,actor_user_id,device_id,action,entity_table,entity_id,after_data
  ) values (
    v.store_id,v_actor,v.device_id,'staff_payroll_entry_recorded',
    'staff_transactions',v.entity_id,x
  );

  update public.sync_inbox set status='applied',processed_at=now(),
    result=jsonb_build_object('status','applied','staff_transaction_id',v.entity_id)
  where id=v.id;
  return jsonb_build_object('status','applied','staff_transaction_id',v.entity_id);
end;
$function$;

revoke all on function private.apply_staff_transaction_command_core(uuid) from public, anon, authenticated;

do $patch$
declare
  v_definition text;
  v_old text := $old$  if v_inbox.entity_table not in ('products','suppliers','staff','stock_commands','store_expenses') then$old$;
  v_new text := $new$  if v_inbox.entity_table='staff_transaction_commands' then
    return private.apply_staff_transaction_command_core(v_inbox.id);
  end if;
  if v_inbox.entity_table not in ('products','suppliers','staff','stock_commands','store_expenses') then$new$;
begin
  select pg_get_functiondef('private.process_sync_inbox_core(uuid)'::regprocedure)
  into v_definition;
  if position(v_old in v_definition)=0 then
    raise exception 'expected_sync_processor_insertion_point_not_found';
  end if;
  v_definition:=replace(v_definition,v_old,v_new);
  execute v_definition;
end;
$patch$;


-- Informational staff personal expenses are separate from payroll and store expenses.
create or replace function private.apply_staff_personal_expense_command_core(p_inbox_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare
 v public.sync_inbox%rowtype;
 v_actor uuid:=auth.uid();
 x jsonb;
 v_staff public.staff%rowtype;
 v_existing public.staff_personal_expenses%rowtype;
 v_amount bigint;
 v_occurred_at timestamptz;
begin
 if v_actor is null then raise exception 'authentication required' using errcode='28000'; end if;
 select * into v from public.sync_inbox where id=p_inbox_id for update;
 if not found or v.status<>'queued' then raise exception 'only_queued_staff_personal_expense_commands_can_be_processed' using errcode='55000'; end if;
 if v.entity_table<>'staff_personal_expense_commands' or v.operation<>'insert' or v.base_revision<>0
    or v.entity_id is distinct from v.idempotency_key then
   raise exception 'invalid_staff_personal_expense_command_envelope' using errcode='22023';
 end if;
 if not private.has_store_role(v.store_id,array['owner','admin','manager']::text[]) then
   raise exception 'manager_role_required_to_apply_staff_personal_expenses' using errcode='42501';
 end if;
 x:=v.payload;
 if jsonb_typeof(x)<>'object'
    or x - array['id','store_id','staff_id','staff_name_snapshot','title','amount_toman','occurred_at','notes']::text[] <> '{}'::jsonb
    or not (x ?& array['id','store_id','staff_id','staff_name_snapshot','title','amount_toman','occurred_at','notes']) then
   raise exception 'invalid_staff_personal_expense_payload' using errcode='22023';
 end if;
 if (x->>'id')::uuid is distinct from v.entity_id or (x->>'store_id')::uuid is distinct from v.store_id then
   raise exception 'staff_personal_expense_identity_mismatch' using errcode='22023';
 end if;
 if not exists(select 1 from public.devices d where d.id=v.device_id and d.store_id=v.store_id
   and d.user_id=v.actor_user_id and d.deleted_at is null) or v.actor_user_id is distinct from v_actor then
   raise exception 'staff_personal_expense_device_not_owned' using errcode='42501';
 end if;
 v_amount:=(x->>'amount_toman')::bigint;
 v_occurred_at:=(x->>'occurred_at')::timestamptz;
 if v_amount is null or v_amount<=0 or v_occurred_at is null
    or nullif(btrim(x->>'staff_name_snapshot'),'') is null
    or nullif(btrim(x->>'title'),'') is null then
   raise exception 'invalid_staff_personal_expense_fields' using errcode='22023';
 end if;
 select * into v_staff from public.staff where id=(x->>'staff_id')::uuid
   and store_id=v.store_id and deleted_at is null and is_active for update;
 if not found then raise exception 'active_staff_not_found' using errcode='23503'; end if;

 select * into v_existing from public.staff_personal_expenses
 where store_id=v.store_id and (id=v.entity_id or idempotency_key=v.idempotency_key) for update;
 if found then
   if v_existing.staff_id is distinct from v_staff.id
      or v_existing.staff_name_snapshot is distinct from x->>'staff_name_snapshot'
      or v_existing.title is distinct from x->>'title'
      or v_existing.amount_toman is distinct from v_amount
      or v_existing.occurred_at is distinct from v_occurred_at
      or v_existing.notes is distinct from x->>'notes' then
     raise exception 'staff_personal_expense_idempotency_payload_mismatch' using errcode='23505';
   end if;
   update public.sync_inbox set status='applied',processed_at=now(),
    result=jsonb_build_object('status','already_recorded','personal_expense_id',v_existing.id) where id=v.id;
   return jsonb_build_object('status','already_recorded','personal_expense_id',v_existing.id);
 end if;

 insert into public.staff_personal_expenses(
   id,store_id,staff_id,staff_name_snapshot,title,amount_toman,occurred_at,notes,
   device_id,idempotency_key
 ) values (
   v.entity_id,v.store_id,v_staff.id,x->>'staff_name_snapshot',x->>'title',v_amount,v_occurred_at,
   x->>'notes',v.device_id,v.idempotency_key
 );
 insert into public.audit_logs(store_id,actor_user_id,device_id,action,entity_table,entity_id,after_data)
 values(v.store_id,v_actor,v.device_id,'staff_personal_expense_recorded',
   'staff_personal_expenses',v.entity_id,x);
 update public.sync_inbox set status='applied',processed_at=now(),
  result=jsonb_build_object('status','applied','personal_expense_id',v.entity_id) where id=v.id;
 return jsonb_build_object('status','applied','personal_expense_id',v.entity_id);
end;
$function$;
revoke all on function private.apply_staff_personal_expense_command_core(uuid) from public,anon,authenticated;

do $patch$
declare
 v_definition text;
 v_old text := $old$  if v_inbox.entity_table not in ('products','suppliers','staff','stock_commands','store_expenses') then$old$;
 v_new text := $new$  if v_inbox.entity_table='staff_personal_expense_commands' then
    return private.apply_staff_personal_expense_command_core(v_inbox.id);
  end if;
  if v_inbox.entity_table='staff_transaction_commands' then
    return private.apply_staff_transaction_command_core(v_inbox.id);
  end if;
  if v_inbox.entity_table not in ('products','suppliers','staff','stock_commands','store_expenses') then$new$;
begin
 select pg_get_functiondef('private.process_sync_inbox_core(uuid)'::regprocedure) into v_definition;
 if position(v_old in v_definition)=0 then raise exception 'expected_sync_processor_insertion_point_not_found'; end if;
 v_definition:=replace(v_definition,v_old,v_new);
 execute v_definition;
end;
$patch$;
