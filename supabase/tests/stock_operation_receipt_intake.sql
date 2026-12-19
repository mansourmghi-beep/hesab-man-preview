begin;

-- Fixtures for authenticated receipt intake. All rows are rolled back.
set session_replication_role = replica;
insert into auth.users(id) values
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
 ('dddddddd-dddd-4ddd-8ddd-dddddddddddd')
on conflict (id) do nothing;
insert into public.stores(id,name,owner_user_id)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Receipt intake test','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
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
values ('ffffffff-ffff-4fff-8fff-ffffffffffff','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Receipt intake product','عدد',100,150)
on conflict (store_id,id) do nothing;
set session_replication_role = origin;

set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
set local role authenticated;

do $test$
declare
  v_op jsonb := jsonb_build_object(
    'store_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'device_id','cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    'device_sequence',1,
    'command_id','11111111-1111-4111-8111-111111111111',
    'operation_kind','manual_stock',
    'entity_id','11111111-1111-4111-8111-111111111111',
    'payload',jsonb_build_object(
      'action','opening','id','11111111-1111-4111-8111-111111111111',
      'store_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'product_id','ffffffff-ffff-4fff-8fff-ffffffffffff',
      'quantity',10,'unit_cost_toman',100
    ),
    'affected_product_ids',jsonb_build_array('ffffffff-ffff-4fff-8fff-ffffffffffff'),
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(
      jsonb_build_object(
        'product_id','ffffffff-ffff-4fff-8fff-ffffffffffff',
        'base_stock_revision',0,
        'predecessor_invoice_ids','[]'::jsonb,
        'predecessor_stock_command_ids','[]'::jsonb
      )
    ))
  );
  v_first jsonb;
  v_retry jsonb;
  v_changed jsonb;
  v_second jsonb;
begin
  v_first := public.submit_stock_operation_receipt(v_op);
  if v_first->>'status'<>'queued' or (v_first->>'duplicate')::boolean then
    raise exception 'receipt_intake_first_submission_invalid';
  end if;

  v_retry := public.submit_stock_operation_receipt(v_op);
  if (v_retry->>'duplicate')::boolean is not true
     or v_retry->>'receipt_id' is distinct from v_first->>'receipt_id' then
    raise exception 'receipt_intake_retry_not_idempotent';
  end if;

  -- Explicit JSON nulls must not slip through SQL three-valued IF logic.
  begin
    perform public.submit_stock_operation_receipt(
      jsonb_set(v_op,'{operation_kind}','null'::jsonb)
    );
    raise exception 'receipt_intake_null_operation_kind_was_accepted';
  exception when sqlstate '0A000' then
    if sqlerrm<>'stock_receipt_operation_kind_not_yet_supported' then raise; end if;
  end;

  begin
    perform public.submit_stock_operation_receipt(
      jsonb_set(v_op,'{payload,action}','null'::jsonb)
    );
    raise exception 'receipt_intake_null_action_was_accepted';
  exception when sqlstate '22023' then
    if sqlerrm<>'manual_stock_payload_invalid' then raise; end if;
  end;

  v_changed := jsonb_set(v_op,'{payload,quantity}','11'::jsonb);
  begin
    perform public.submit_stock_operation_receipt(v_changed);
    raise exception 'receipt_intake_changed_payload_was_accepted';
  exception when sqlstate '22023' then
    if sqlerrm<>'stock_receipt_idempotency_payload_mismatch' then raise; end if;
  end;

  v_second := jsonb_set(v_op,'{command_id}','"22222222-2222-4222-8222-222222222222"'::jsonb);
  v_second := jsonb_set(v_second,'{entity_id}','"22222222-2222-4222-8222-222222222222"'::jsonb);
  v_second := jsonb_set(v_second,'{payload,id}','"22222222-2222-4222-8222-222222222222"'::jsonb);
  begin
    perform public.submit_stock_operation_receipt(v_second);
    raise exception 'receipt_intake_duplicate_device_sequence_was_accepted';
  exception when unique_violation then
    if sqlerrm<>'stock_receipt_device_sequence_already_used' then raise; end if;
  end;

end;
$test$;

-- Verify private storage and no stock side effect as the migration owner.
reset role;
do $private_assertions$
begin
  if exists(select 1 from public.stock_movements where store_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') then
    raise exception 'receipt_intake_mutated_stock_before_processing';
  end if;
  if (select count(*) from public.stock_operation_receipts where store_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')<>1 then
    raise exception 'receipt_intake_persisted_unexpected_receipt_count';
  end if;
  if has_table_privilege('authenticated','public.stock_operation_receipts','SELECT') then
    raise exception 'authenticated_can_read_private_stock_receipts';
  end if;
end;
$private_assertions$;

-- A viewer role and a device owned by that viewer must still be denied.
set local request.jwt.claim.sub = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
set local role authenticated;
do $unauthorized$
declare
  v_op jsonb := jsonb_build_object(
    'store_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'device_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    'device_sequence',1,
    'command_id','33333333-3333-4333-8333-333333333333',
    'operation_kind','manual_stock',
    'entity_id','33333333-3333-4333-8333-333333333333',
    'payload',jsonb_build_object(
      'action','opening','id','33333333-3333-4333-8333-333333333333',
      'store_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'product_id','ffffffff-ffff-4fff-8fff-ffffffffffff',
      'quantity',1,'unit_cost_toman',100
    ),
    'affected_product_ids',jsonb_build_array('ffffffff-ffff-4fff-8fff-ffffffffffff'),
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(
      jsonb_build_object(
        'product_id','ffffffff-ffff-4fff-8fff-ffffffffffff',
        'base_stock_revision',0,
        'predecessor_invoice_ids','[]'::jsonb,
        'predecessor_stock_command_ids','[]'::jsonb
      )
    ))
  );
begin
  begin
    perform public.submit_stock_operation_receipt(v_op);
    raise exception 'receipt_intake_viewer_was_authorized';
  exception when insufficient_privilege then
    if sqlerrm<>'stock_receipt_role_not_authorized' then raise; end if;
  end;
end;
$unauthorized$;

rollback;
