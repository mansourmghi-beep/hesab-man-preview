\set ON_ERROR_STOP on

begin;

-- Disposable local database only: verify the authenticated sync boundary
-- preserves and validates the durable stock ordering envelope.

set session_replication_role = replica;
insert into auth.users(id)
values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
on conflict (id) do nothing;

insert into public.stores(id,name,owner_user_id)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Stock sync envelope test','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
on conflict (id) do nothing;

insert into public.store_members(store_id,user_id,role)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','owner')
on conflict (store_id,user_id) do update set role='owner',deleted_at=null;

insert into public.devices(id,store_id,user_id,platform)
values (
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  'windows'
)
on conflict (store_id,id) do nothing;

insert into public.products(id,store_id,name,unit_name,purchase_price_toman,sale_price_toman)
values (
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'Stock envelope item','عدد',100,150
)
on conflict (store_id,id) do nothing;
set session_replication_role = origin;

set role authenticated;
select set_config('request.jwt.claim.sub','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',false);
select set_config('request.jwt.claim.role','authenticated',false);

-- A valid command persists sequence and exact product checkpoint separately
-- from its business payload.
select public.receive_sync_batch(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  jsonb_build_array(jsonb_build_object(
    'entity_table','stock_commands',
    'entity_id','11111111-1111-4111-8111-111111111111',
    'operation','insert',
    'idempotency_key','11111111-1111-4111-8111-111111111111',
    'base_revision',0,
    'device_sequence',1,
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(jsonb_build_object(
        'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        'base_stock_revision',0,
        'predecessor_invoice_ids','[]'::jsonb,
        'predecessor_stock_command_ids','[]'::jsonb
      ))),
    'payload',jsonb_build_object(
      'id','11111111-1111-4111-8111-111111111111',
      'store_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'action','opening',
      'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      'quantity',5,
      'unit_cost_toman',100,
      'notes',null
    )
  ))
);

do $assert$
begin
  if not exists (
    select 1 from public.sync_inbox
    where store_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      and device_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
      and idempotency_key='11111111-1111-4111-8111-111111111111'
      and device_sequence=1
      and stock_basis=jsonb_build_object('version',1,'products',jsonb_build_array(jsonb_build_object(
        'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        'base_stock_revision',0,
        'predecessor_invoice_ids','[]'::jsonb,
        'predecessor_stock_command_ids','[]'::jsonb
      )))
  ) then raise exception 'stock_sync_metadata_not_persisted'; end if;
end;
$assert$;

-- The batch processor must leave the newly staged stock command queued.
-- It must not route it through the legacy stock batch core or write a movement.
do $held$
declare
  v_result jsonb;
begin
  v_result := public.process_sync_inbox_batch(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',25
  );
  if coalesce((v_result->>'processed')::integer,-1) <> 0 then
    raise exception 'legacy_batch_processor_consumed_held_stock_command: %',v_result;
  end if;
  if not exists (
    select 1 from public.sync_inbox
    where store_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      and idempotency_key='11111111-1111-4111-8111-111111111111'
      and status='queued'
  ) then
    raise exception 'held_stock_command_did_not_remain_queued';
  end if;
  if exists (
    select 1 from public.stock_movements
    where store_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      and product_id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  ) then
    raise exception 'legacy_batch_processor_wrote_stock_movement';
  end if;
end;
$held$;

-- Delivery may be out of order: sequence 3 can be staged before sequence 2.
-- The receipt processor, not inbox arrival time, will enforce predecessor order.
select public.receive_sync_batch(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  jsonb_build_array(jsonb_build_object(
    'entity_table','stock_commands',
    'entity_id','55555555-5555-4555-8555-555555555555',
    'operation','insert','idempotency_key','55555555-5555-4555-8555-555555555555',
    'base_revision',0,'device_sequence',3,
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(jsonb_build_object(
      'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','base_stock_revision',0,
      'predecessor_invoice_ids','[]'::jsonb,
      'predecessor_stock_command_ids',jsonb_build_array('22222222-2222-4222-8222-222222222222')
    ))),
    'payload',jsonb_build_object(
      'id','55555555-5555-4555-8555-555555555555',
      'store_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'action','adjustment_in','product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      'quantity',3,'unit_cost_toman',100,'notes','arrived first: sequence 3'
    )
  ))
);

-- Now deliver the missing predecessor (sequence 2), which depends on sequence 1.
select public.receive_sync_batch(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  jsonb_build_array(jsonb_build_object(
    'entity_table','stock_commands',
    'entity_id','22222222-2222-4222-8222-222222222222',
    'operation','insert','idempotency_key','22222222-2222-4222-8222-222222222222',
    'base_revision',0,'device_sequence',2,
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(jsonb_build_object(
      'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','base_stock_revision',0,
      'predecessor_invoice_ids','[]'::jsonb,
      'predecessor_stock_command_ids',jsonb_build_array('11111111-1111-4111-8111-111111111111')
    ))),
    'payload',jsonb_build_object(
      'id','22222222-2222-4222-8222-222222222222',
      'store_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'action','adjustment_in','product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      'quantity',2,'unit_cost_toman',100,'notes','arrived second: sequence 2'
    )
  ))
);

do $out_of_order$
begin
  if (select count(*) from public.sync_inbox
      where store_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        and device_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
        and entity_table='stock_commands'
        and device_sequence in (1,2,3) and status='queued') <> 3 then
    raise exception 'out_of_order_stock_receipts_not_all_queued';
  end if;
  if (select idempotency_key from public.sync_inbox
      where store_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        and device_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
        and device_sequence=3)
      <> '55555555-5555-4555-8555-555555555555'::uuid then
    raise exception 'out_of_order_sequence_3_not_preserved';
  end if;
end;
$out_of_order$;

-- A different command cannot reuse an already received device sequence.
do $duplicate_sequence$
declare
  v_rejected boolean := false;
begin
  begin
    perform public.receive_sync_batch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      jsonb_build_array(jsonb_build_object(
        'entity_table','stock_commands',
        'entity_id','77777777-7777-4777-8777-777777777777',
        'operation','insert','idempotency_key','77777777-7777-4777-8777-777777777777',
        'base_revision',0,'device_sequence',3,
        'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(jsonb_build_object(
          'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','base_stock_revision',0,
          'predecessor_invoice_ids','[]'::jsonb,'predecessor_stock_command_ids','[]'::jsonb
        ))),
        'payload',jsonb_build_object(
          'id','77777777-7777-4777-8777-777777777777',
          'store_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          'action','adjustment_in','product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          'quantity',1,'unit_cost_toman',100,'notes','duplicate sequence'
        )
      ))
    );
  exception when unique_violation then
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'duplicate_device_sequence_was_not_rejected'; end if;
end;
$duplicate_sequence$;

-- An exact retry is accepted idempotently; reusing the command id with
-- different sequence/basis metadata must be rejected.
select public.receive_sync_batch(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  jsonb_build_array(jsonb_build_object(
    'entity_table','stock_commands',
    'entity_id','11111111-1111-4111-8111-111111111111',
    'operation','insert',
    'idempotency_key','11111111-1111-4111-8111-111111111111',
    'base_revision',0,
    'device_sequence',1,
    'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(jsonb_build_object(
        'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        'base_stock_revision',0,
        'predecessor_invoice_ids','[]'::jsonb,
        'predecessor_stock_command_ids','[]'::jsonb
      ))),
    'payload',jsonb_build_object(
      'id','11111111-1111-4111-8111-111111111111',
      'store_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'action','opening',
      'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      'quantity',5,
      'unit_cost_toman',100,
      'notes',null
    )
  ))
);

do $test$
declare
  v_rejected boolean := false;
begin
  begin
    perform public.receive_sync_batch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      jsonb_build_array(jsonb_build_object(
        'entity_table','stock_commands',
        'entity_id','11111111-1111-4111-8111-111111111111',
        'operation','insert',
        'idempotency_key','11111111-1111-4111-8111-111111111111',
        'base_revision',0,
        'device_sequence',2,
        'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(jsonb_build_object(
        'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        'base_stock_revision',0,
        'predecessor_invoice_ids','[]'::jsonb,
        'predecessor_stock_command_ids','[]'::jsonb
      ))),
        'payload',jsonb_build_object(
          'id','11111111-1111-4111-8111-111111111111',
          'store_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          'action','opening',
          'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          'quantity',5,
          'unit_cost_toman',100,
          'notes',null
        )
      ))
    );
  exception when sqlstate '22023' then
    v_rejected := true;
  end;
  if not v_rejected then
    raise exception 'stock_idempotency_metadata_mismatch_was_not_rejected';
  end if;
end;
$test$;

-- Missing ordering metadata is not accepted for new stock commands.
do $test$
begin
  begin
    perform public.receive_sync_batch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      jsonb_build_array(jsonb_build_object(
        'entity_table','stock_commands',
        'entity_id','66666666-6666-4666-8666-666666666666',
        'operation','insert',
        'idempotency_key','66666666-6666-4666-8666-666666666666',
        'base_revision',0,
        'payload',jsonb_build_object(
          'id','66666666-6666-4666-8666-666666666666',
          'store_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          'action','adjustment_in',
          'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          'quantity',1,
          'unit_cost_toman',100,
          'notes','test'
        )
      ))
    );
    raise exception 'stock_command_without_sequence_was_not_rejected';
  exception when sqlstate '22023' then
    null;
  end;
end;
$test$;

-- Duplicate predecessor IDs are rejected even when every ID is syntactically valid.
do $test$
declare
  v_rejected boolean := false;
begin
  begin
    perform public.receive_sync_batch(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      jsonb_build_array(jsonb_build_object(
        'entity_table','stock_commands',
        'entity_id','33333333-3333-4333-8333-333333333333',
        'operation','insert',
        'idempotency_key','33333333-3333-4333-8333-333333333333',
        'base_revision',0,
        'device_sequence',2,
        'stock_basis',jsonb_build_object('version',1,'products',jsonb_build_array(jsonb_build_object(
          'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          'base_stock_revision',0,
          'predecessor_invoice_ids',jsonb_build_array(
            '44444444-4444-4444-8444-444444444444',
            '44444444-4444-4444-8444-444444444444'
          ),
          'predecessor_stock_command_ids','[]'::jsonb
        ))),
        'payload',jsonb_build_object(
          'id','33333333-3333-4333-8333-333333333333',
          'store_id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          'action','adjustment_in',
          'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          'quantity',1,
          'unit_cost_toman',100,
          'notes','test'
        )
      ))
    );
    raise exception 'duplicate_stock_predecessor_was_not_rejected';
  exception when sqlstate '22023' then
    v_rejected := true;
  end;
  if not v_rejected then
    raise exception 'duplicate_stock_predecessor_was_not_rejected';
  end if;
end;
$test$;



-- The validator is private; run its direct unit checks as the migration owner.
reset role;

-- Exercise the basis validator directly with malformed nested JSON. These
-- cases guard against SQL NULL/three-valued-logic and unsafe cast regressions.
do $basis_tests$
declare
  v_valid jsonb := jsonb_build_object('version',1,'products',jsonb_build_array(jsonb_build_object(
    'product_id','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    'base_stock_revision',0,
    'predecessor_invoice_ids','[]'::jsonb,
    'predecessor_stock_command_ids','[]'::jsonb
  )));
  v_bad jsonb;
  v_cases jsonb[] := array[
    jsonb_set(v_valid,'{version}','null'::jsonb),
    jsonb_set(v_valid,'{products,0,base_stock_revision}','1.5'::jsonb),
    jsonb_set(v_valid,'{products,0,predecessor_invoice_ids}','null'::jsonb),
    jsonb_set(v_valid,'{products,0,predecessor_stock_command_ids}','[1]'::jsonb),
    jsonb_set(v_valid,'{products,0,product_id}','"not-a-uuid"'::jsonb),
    jsonb_set(v_valid,'{products}','[]'::jsonb)
  ];
begin
  if private.stock_command_basis_valid(v_valid,'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee') is distinct from true then
    raise exception 'valid_stock_basis_rejected';
  end if;
  foreach v_bad in array v_cases loop
    if private.stock_command_basis_valid(v_bad,'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee') is distinct from false then
      raise exception 'malformed_stock_basis_accepted: %',v_bad;
    end if;
  end loop;
end;
$basis_tests$;

reset role;
select 'stock sync envelope tests passed' as result;

rollback;
