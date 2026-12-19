begin;

set session_replication_role = replica;
insert into auth.users(id) values
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
 ('dddddddd-dddd-4ddd-8ddd-dddddddddddd')
on conflict (id) do nothing;
insert into public.stores(id,name,owner_user_id)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Receipt processor test','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
on conflict (id) do nothing;
insert into public.store_members(store_id,user_id,role)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','owner'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','dddddddd-dddd-4ddd-8ddd-dddddddddddd','viewer')
on conflict (store_id,user_id) do update set role=excluded.role,deleted_at=null;
insert into public.devices(id,store_id,user_id,platform)
values
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','windows'),
 ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','dddddddd-dddd-4ddd-8ddd-dddddddddddd','ios')
on conflict (store_id,id) do nothing;
insert into public.products(id,store_id,name,unit_name,purchase_price_toman,sale_price_toman)
values ('ffffffff-ffff-4fff-8fff-ffffffffffff','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Processor product','عدد',100,150)
on conflict (store_id,id) do nothing;
set session_replication_role = origin;

set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
set local role authenticated;

do $test$
declare
  v_store constant uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  v_device constant uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  v_product constant uuid := 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  v_cmd1 constant uuid := '11111111-1111-4111-8111-111111111111';
  v_cmd2 constant uuid := '22222222-2222-4222-8222-222222222222';
  v_cmd3 constant uuid := '33333333-3333-4333-8333-333333333333';
  v_cmd4 constant uuid := '44444444-4444-4444-8444-444444444444';
  v_cmd5 constant uuid := '55555555-5555-4555-8555-555555555555';
  v_op jsonb;
  v_receipt jsonb;
  v_result jsonb;
  v_cmd5_receipt uuid;
  v_count integer;
  v_qty numeric;
  v_revision bigint;
begin
  -- Sequence 1: opening stock is applied exactly once.
  v_op := jsonb_build_object(
    'store_id',v_store,'device_id',v_device,'device_sequence',1,
    'command_id',v_cmd1,'operation_kind','manual_stock','entity_id',v_cmd1,
    'payload',jsonb_build_object('id',v_cmd1,'store_id',v_store,'action','opening',
      'product_id',v_product,'quantity',10,'unit_cost_toman',100),
    'affected_product_ids',jsonb_build_array(v_product),
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(
      jsonb_build_object('product_id',v_product,'base_stock_revision',0,
        'predecessor_invoice_ids','[]'::jsonb,'predecessor_stock_command_ids','[]'::jsonb)
    ))
  );
  v_receipt := public.submit_stock_operation_receipt(v_op);
  v_result := public.process_stock_operation_receipt((v_receipt->>'receipt_id')::uuid);
  if v_result->>'status'<>'applied' then
    raise exception 'receipt_processor_opening_not_applied: %',v_result;
  end if;

  -- Sequence 2: a later adjustment accounts for the complete prior chain.
  v_op := jsonb_build_object(
    'store_id',v_store,'device_id',v_device,'device_sequence',2,
    'command_id',v_cmd2,'operation_kind','manual_stock','entity_id',v_cmd2,
    'payload',jsonb_build_object('id',v_cmd2,'store_id',v_store,'action','adjustment_in',
      'product_id',v_product,'quantity',2,'unit_cost_toman',120,'notes','test adjustment'),
    'affected_product_ids',jsonb_build_array(v_product),
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(
      jsonb_build_object('product_id',v_product,'base_stock_revision',0,
        'predecessor_invoice_ids','[]'::jsonb,
        'predecessor_stock_command_ids',jsonb_build_array(v_cmd1))
    ))
  );
  v_receipt := public.submit_stock_operation_receipt(v_op);
  v_result := public.process_stock_operation_receipt((v_receipt->>'receipt_id')::uuid);
  if v_result->>'status'<>'applied' then
    raise exception 'receipt_processor_adjustment_not_applied: %',v_result;
  end if;

  -- A stale basis with no declared predecessor must conflict, not rebase.
  v_op := jsonb_build_object(
    'store_id',v_store,'device_id',v_device,'device_sequence',3,
    'command_id',v_cmd3,'operation_kind','manual_stock','entity_id',v_cmd3,
    'payload',jsonb_build_object('id',v_cmd3,'store_id',v_store,'action','adjustment_in',
      'product_id',v_product,'quantity',1,'unit_cost_toman',100,'notes','stale basis'),
    'affected_product_ids',jsonb_build_array(v_product),
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(
      jsonb_build_object('product_id',v_product,'base_stock_revision',0,
        'predecessor_invoice_ids','[]'::jsonb,'predecessor_stock_command_ids','[]'::jsonb)
    ))
  );
  v_receipt := public.submit_stock_operation_receipt(v_op);
  v_result := public.process_stock_operation_receipt((v_receipt->>'receipt_id')::uuid);
  if v_result->>'status'<>'conflict'
     or v_result->>'error_code'<>'stock_basis_has_unaccounted_server_movement' then
    raise exception 'receipt_processor_stale_basis_not_conflicted: %',v_result;
  end if;

  -- Sequence 5 arrives before sequence 4 and must remain deferred.
  v_op := jsonb_build_object(
    'store_id',v_store,'device_id',v_device,'device_sequence',5,
    'command_id',v_cmd5,'operation_kind','manual_stock','entity_id',v_cmd5,
    'payload',jsonb_build_object('id',v_cmd5,'store_id',v_store,'action','adjustment_in',
      'product_id',v_product,'quantity',1,'unit_cost_toman',100,'notes','late predecessor'),
    'affected_product_ids',jsonb_build_array(v_product),
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(
      jsonb_build_object('product_id',v_product,'base_stock_revision',0,
        'predecessor_invoice_ids','[]'::jsonb,
        'predecessor_stock_command_ids',jsonb_build_array(v_cmd1,v_cmd2,v_cmd4))
    ))
  );
  v_receipt := public.submit_stock_operation_receipt(v_op);
  v_cmd5_receipt := (v_receipt->>'receipt_id')::uuid;
  v_result := public.process_stock_operation_receipt(v_cmd5_receipt);
  if v_result->>'status'<>'queued' or (v_result->>'deferred')::boolean is not true then
    raise exception 'receipt_processor_missing_predecessor_not_deferred: %',v_result;
  end if;

  -- Sequence 4 arrives; after it applies, sequence 5 can be retried safely.
  v_op := jsonb_build_object(
    'store_id',v_store,'device_id',v_device,'device_sequence',4,
    'command_id',v_cmd4,'operation_kind','manual_stock','entity_id',v_cmd4,
    'payload',jsonb_build_object('id',v_cmd4,'store_id',v_store,'action','adjustment_in',
      'product_id',v_product,'quantity',1,'unit_cost_toman',100,'notes','predecessor arrives'),
    'affected_product_ids',jsonb_build_array(v_product),
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(
      jsonb_build_object('product_id',v_product,'base_stock_revision',0,
        'predecessor_invoice_ids','[]'::jsonb,
        'predecessor_stock_command_ids',jsonb_build_array(v_cmd1,v_cmd2))
    ))
  );
  v_receipt := public.submit_stock_operation_receipt(v_op);
  v_result := public.process_stock_operation_receipt((v_receipt->>'receipt_id')::uuid);
  if v_result->>'status'<>'applied' then
    raise exception 'receipt_processor_late_predecessor_not_applied: %',v_result;
  end if;

  v_result := public.process_stock_operation_receipt(v_cmd5_receipt);
  if v_result->>'status'<>'applied' then
    raise exception 'receipt_processor_deferred_descendant_not_applied: %',v_result;
  end if;

  -- A client must not bypass an earlier queued same-device receipt by
  -- omitting it from predecessor_stock_command_ids.
  select coalesce(max(sc.revision),0) into v_revision
  from public.sync_changes sc
  where sc.store_id=v_store and sc.entity_table='stock_movements'
    and sc.payload->>'product_id'=v_product::text;

  v_op := jsonb_build_object(
    'store_id',v_store,'device_id',v_device,'device_sequence',6,
    'command_id','66666666-6666-4666-8666-666666666666',
    'operation_kind','manual_stock','entity_id','66666666-6666-4666-8666-666666666666',
    'payload',jsonb_build_object('id','66666666-6666-4666-8666-666666666666',
      'store_id',v_store,'action','adjustment_in','product_id',v_product,
      'quantity',1,'unit_cost_toman',100,'notes','earlier queued command'),
    'affected_product_ids',jsonb_build_array(v_product),
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(
      jsonb_build_object('product_id',v_product,'base_stock_revision',v_revision,
        'predecessor_invoice_ids','[]'::jsonb,'predecessor_stock_command_ids','[]'::jsonb)
    ))
  );
  v_receipt := public.submit_stock_operation_receipt(v_op);
  -- Intentionally leave sequence 6 queued.

  v_op := jsonb_build_object(
    'store_id',v_store,'device_id',v_device,'device_sequence',7,
    'command_id','77777777-7777-4777-8777-777777777777',
    'operation_kind','manual_stock','entity_id','77777777-7777-4777-8777-777777777777',
    'payload',jsonb_build_object('id','77777777-7777-4777-8777-777777777777',
      'store_id',v_store,'action','adjustment_in','product_id',v_product,
      'quantity',1,'unit_cost_toman',100,'notes','omitted predecessor'),
    'affected_product_ids',jsonb_build_array(v_product),
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(
      jsonb_build_object('product_id',v_product,'base_stock_revision',v_revision,
        'predecessor_invoice_ids','[]'::jsonb,'predecessor_stock_command_ids','[]'::jsonb)
    ))
  );
  v_receipt := public.submit_stock_operation_receipt(v_op);
  v_result := public.process_stock_operation_receipt((v_receipt->>'receipt_id')::uuid);
  if v_result->>'status'<>'queued'
     or v_result->>'reason'<>'earlier_device_stock_receipt_pending' then
    raise exception 'receipt_processor_omitted_earlier_predecessor_not_deferred: %',v_result;
  end if;

  -- Apply the earlier command; retrying the later command must now conflict
  -- on the changed stock watermark rather than silently overtake it.
  v_op := null;
  select public.process_stock_operation_receipt(r.id) into v_result
  from public.stock_operation_receipts r
  where r.command_id='66666666-6666-4666-8666-666666666666';
  if v_result->>'status'<>'applied' then
    raise exception 'receipt_processor_earlier_queued_command_not_applied: %',v_result;
  end if;
  select public.process_stock_operation_receipt(r.id) into v_result
  from public.stock_operation_receipts r
  where r.command_id='77777777-7777-4777-8777-777777777777';
  if v_result->>'status'<>'conflict'
     or v_result->>'error_code'<>'stock_basis_has_unaccounted_server_movement' then
    raise exception 'receipt_processor_omitted_predecessor_was_not_conflicted: %',v_result;
  end if;

  -- Retry is terminal/idempotent and must not create another movement.
  v_result := public.process_stock_operation_receipt(v_cmd5_receipt);
  if v_result->>'status'<>'applied' then
    raise exception 'receipt_processor_terminal_retry_failed: %',v_result;
  end if;

  select count(*),sum(quantity_delta) into v_count,v_qty
  from public.stock_movements
  where store_id=v_store and product_id=v_product and deleted_at is null;
  if v_count<>5 or v_qty<>15 then
    raise exception 'receipt_processor_stock_effect_mismatch: count %, quantity %',v_count,v_qty;
  end if;
end;
$test$;

-- Capture the opaque receipt ID as database owner, then verify actor isolation.
reset role;
select set_config('test.receipt_id',id::text,true)
from public.stock_operation_receipts
where command_id='11111111-1111-4111-8111-111111111111';
set local request.jwt.claim.sub = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
set local role authenticated;
do $unauthorized$
declare
  v_receipt_id uuid := current_setting('test.receipt_id')::uuid;
begin
  begin
    perform public.process_stock_operation_receipt(v_receipt_id);
    raise exception 'receipt_processor_other_actor_was_authorized';
  exception when insufficient_privilege then
    if sqlerrm<>'stock_receipt_processing_not_authorized' then raise; end if;
  end;
end;
$unauthorized$;

rollback;
