begin;

-- Schema-only checks for the dormant stock receipt foundation.
-- Run against the disposable local Supabase database after db reset.

do $test$
declare
  v_table oid := to_regclass('public.stock_operation_receipts');
  v_rls boolean;
  v_trigger_count integer;
  v_constraint_count integer;
begin
  if v_table is null then
    raise exception 'stock_operation_receipts_table_missing';
  end if;

  select c.relrowsecurity into v_rls
  from pg_class c where c.oid = v_table;
  if not v_rls then raise exception 'stock_operation_receipts_rls_not_enabled'; end if;

  if has_table_privilege('authenticated', v_table, 'SELECT')
     or has_table_privilege('authenticated', v_table, 'INSERT')
     or has_table_privilege('authenticated', v_table, 'UPDATE')
     or has_table_privilege('authenticated', v_table, 'DELETE') then
    raise exception 'authenticated_role_has_direct_receipt_table_access';
  end if;

  select count(*) into v_trigger_count
  from pg_trigger
  where tgrelid = v_table and not tgisinternal
    and tgname = 'stock_operation_receipts_guard_mutation'
    and tgenabled <> 'D';
  if v_trigger_count <> 1 then
    raise exception 'stock_operation_receipt_guard_trigger_missing';
  end if;

  select count(*) into v_constraint_count
  from pg_constraint
  where conrelid = v_table
    and contype in ('p','u','f','c');
  if v_constraint_count < 8 then
    raise exception 'stock_operation_receipt_constraints_incomplete';
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and indexname = 'stock_operation_receipts_queued_idx'
  ) then
    raise exception 'stock_operation_receipt_queue_index_missing';
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and indexname = 'stock_operation_receipts_product_ids_idx'
  ) then
    raise exception 'stock_operation_receipt_product_index_missing';
  end if;
end;
$test$;


-- Exercise the immutable receipt state machine with disposable fixture rows.
-- These writes are rolled back with the test transaction.
set session_replication_role = replica;
insert into auth.users(id)
values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
on conflict (id) do nothing;
insert into public.stores(id,name,owner_user_id)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Receipt schema test','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
on conflict (id) do nothing;
insert into public.store_members(store_id,user_id,role)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','owner')
on conflict (store_id,user_id) do update set role='owner',deleted_at=null;
insert into public.devices(id,store_id,user_id,platform)
values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','windows')
on conflict (store_id,id) do nothing;
insert into public.products(id,store_id,name,unit_name,purchase_price_toman,sale_price_toman)
values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Receipt test item','عدد',100,150)
on conflict (store_id,id) do nothing;
set session_replication_role = origin;

insert into public.stock_operation_receipts(
  id,store_id,device_id,actor_user_id,device_sequence,command_id,
  operation_kind,entity_id,payload,payload_hash,affected_product_ids,stock_basis
) values (
  '11111111-1111-4111-8111-111111111111',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  1,'22222222-2222-4222-8222-222222222222',
  'manual_stock','22222222-2222-4222-8222-222222222222',
  '{"action":"opening","quantity":2}'::jsonb,repeat('a',64),
  array['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid],
  '{"version":1,"products":[]}'::jsonb
);

do $behavior$
declare
  v_state text;
begin
  -- Payload identity and content cannot be rewritten after intake.
  begin
    update public.stock_operation_receipts
    set payload = '{"action":"adjustment_out","quantity":99}'::jsonb
    where id='11111111-1111-4111-8111-111111111111';
    raise exception 'receipt_payload_mutation_was_allowed';
  exception when sqlstate '55000' then
    null;
  end;

  -- Queued receipts cannot be edited in place; only a terminal transition is allowed.
  begin
    update public.stock_operation_receipts
    set result='{"status":"still_queued"}'::jsonb
    where id='11111111-1111-4111-8111-111111111111';
    raise exception 'queued_receipt_mutation_was_allowed';
  exception when sqlstate '55000' then
    null;
  end;

  -- The only permitted terminal transition is queued -> terminal.
  update public.stock_operation_receipts
  set status='applied', processed_at=now(),
      result='{"status":"applied"}'::jsonb
  where id='11111111-1111-4111-8111-111111111111';

  begin
    update public.stock_operation_receipts
    set result='{"status":"rewritten"}'::jsonb
    where id='11111111-1111-4111-8111-111111111111';
    raise exception 'terminal_receipt_result_mutation_was_allowed';
  exception when sqlstate '55000' then
    null;
  end;

  begin
    update public.stock_operation_receipts
    set status='conflict', error_code='late_conflict'
    where id='11111111-1111-4111-8111-111111111111';
    raise exception 'terminal_receipt_transition_was_allowed';
  exception when sqlstate '55000' then
    null;
  end;

  begin
    delete from public.stock_operation_receipts
    where id='11111111-1111-4111-8111-111111111111';
    raise exception 'receipt_delete_was_allowed';
  exception when sqlstate '55000' then
    null;
  end;

  -- Device sequence and command identity are independently unique per store.
  begin
    insert into public.stock_operation_receipts(
      store_id,device_id,actor_user_id,device_sequence,command_id,
      operation_kind,entity_id,payload,payload_hash,affected_product_ids,stock_basis
    ) values (
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      1,'33333333-3333-4333-8333-333333333333',
      'manual_stock','33333333-3333-4333-8333-333333333333',
      '{}'::jsonb,repeat('b',64),array['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid],
      '{"version":1,"products":[]}'::jsonb
    );
    raise exception 'duplicate_device_sequence_was_allowed';
  exception when unique_violation then
    null;
  end;

  begin
    insert into public.stock_operation_receipts(
      store_id,device_id,actor_user_id,device_sequence,command_id,
      operation_kind,entity_id,payload,payload_hash,affected_product_ids,stock_basis
    ) values (
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      2,'22222222-2222-4222-8222-222222222222',
      'manual_stock','44444444-4444-4444-8444-444444444444',
      '{}'::jsonb,repeat('c',64),array['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid],
      '{"version":1,"products":[]}'::jsonb
    );
    raise exception 'duplicate_command_id_was_allowed';
  exception when unique_violation then
    null;
  end;
end;
$behavior$;

-- Arrival order is deliberately not constrained by device_sequence.
-- The server intake layer must persist a later sequence before an earlier retry
-- without treating arrival order as execution order. This is schema behavior
-- only: no processor exists yet, so both receipts must remain queued.
insert into public.stock_operation_receipts(
  store_id,device_id,actor_user_id,device_sequence,command_id,
  operation_kind,entity_id,payload,payload_hash,affected_product_ids,stock_basis
) values (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  3,'55555555-5555-4555-8555-555555555555',
  'manual_stock','55555555-5555-4555-8555-555555555555',
  '{"action":"adjustment_in","quantity":3}'::jsonb,repeat('d',64),
  array['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid],
  '{"version":1,"products":[]}'::jsonb
);
insert into public.stock_operation_receipts(
  store_id,device_id,actor_user_id,device_sequence,command_id,
  operation_kind,entity_id,payload,payload_hash,affected_product_ids,stock_basis
) values (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  2,'66666666-6666-4666-8666-666666666666',
  'manual_stock','66666666-6666-4666-8666-666666666666',
  '{"action":"adjustment_in","quantity":2}'::jsonb,repeat('e',64),
  array['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid],
  '{"version":1,"products":[]}'::jsonb
);

do $arrival_order$
begin
  if (select count(*) from public.stock_operation_receipts
      where store_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        and device_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
        and device_sequence in (2,3) and status='queued') <> 2 then
    raise exception 'out_of_order_receipts_not_preserved_as_queued';
  end if;
end;
$arrival_order$;

select 'stock_operation_receipt_schema_ok' as result;

rollback;
