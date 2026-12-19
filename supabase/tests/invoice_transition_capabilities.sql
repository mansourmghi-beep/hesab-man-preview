\set ON_ERROR_STOP on

begin;

-- Disposable local database only. These fixed fixtures never target staging or production.
set session_replication_role = replica;
insert into auth.users(id)
values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
on conflict (id) do nothing;

insert into public.stores(id,name,owner_user_id)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Invoice transition capability test','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
on conflict (id) do nothing;

insert into public.store_members(store_id,user_id,role)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','owner')
on conflict (store_id,user_id) do update set role='owner',deleted_at=null;

insert into public.products(
  id,store_id,name,unit_name,purchase_price_toman,sale_price_toman,revision
) values (
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'Capability test item','عدد',10,100,1
);

insert into public.stock_movements(
  id,store_id,product_id,movement_type,quantity_delta,unit_cost_toman,
  source_type,source_id,created_by
) values (
  'ffffffff-ffff-4fff-8fff-ffffffffffff',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  'opening',5,10,'test_fixture',
  '99999999-9999-4999-8999-999999999999',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
);

insert into public.invoices(
  id,store_id,invoice_kind,internal_number,subtotal_toman,discount_toman,total_toman,status,created_by
) values
(
  '11111111-1111-4111-8111-111111111111',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'sale','CAP-POST',200,0,200,'draft',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
),
(
  '22222222-2222-4222-8222-222222222222',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'sale','CAP-PAY',200,0,200,'draft',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
);

insert into public.invoice_items(
  id,store_id,invoice_id,product_id,product_name_snapshot,quantity,
  unit_name_snapshot,unit_price_toman,unit_cost_toman,line_discount_toman,line_total_toman
) values
(
  '33333333-3333-4333-8333-333333333333',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '11111111-1111-4111-8111-111111111111',
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  'Capability test item',1,'عدد',100,10,0,100
),
(
  '66666666-6666-4666-8666-666666666666',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '11111111-1111-4111-8111-111111111111',
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  'Capability test item',1,'عدد',100,25,0,100
),
(
  '44444444-4444-4444-8444-444444444444',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '22222222-2222-4222-8222-222222222222',
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  'Capability test item',1,'عدد',200,10,0,200
);

set session_replication_role = origin;

set role authenticated;
select set_config('request.jwt.claim.sub','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',false);
select set_config('request.jwt.claim.role','authenticated',false);

-- A caller-settable GUC must not authorize draft -> posted.
do $test$
begin
  perform set_config('app.allow_invoice_cancel','on',true);
  begin
    update public.invoices set status='posted'
    where id='11111111-1111-4111-8111-111111111111';
    raise exception 'direct_draft_post_was_not_rejected';
  exception when sqlstate '42501' then
    null;
  end;
  if (select status from public.invoices where id='11111111-1111-4111-8111-111111111111') <> 'draft' then
    raise exception 'direct_draft_post_changed_invoice';
  end if;
end;
$test$;

-- The trusted posting core must still post and write the stock ledger atomically.
select public.post_invoice('11111111-1111-4111-8111-111111111111');

-- A caller-settable cancellation GUC must not authorize posted -> cancelled.
do $test$
begin
  perform set_config('app.allow_invoice_cancel','on',true);
  begin
    update public.invoices set status='cancelled'
    where id='11111111-1111-4111-8111-111111111111';
    raise exception 'direct_cancel_was_not_rejected';
  exception when sqlstate '42501' then
    null;
  end;
end;
$test$;

-- The trusted cancellation core must still reverse stock and cancel the invoice.
select public.cancel_unpaid_posted_invoice(
  '11111111-1111-4111-8111-111111111111','local capability test'
);

-- The trusted payment core must still settle an invoice.
select public.post_invoice('22222222-2222-4222-8222-222222222222');
select public.record_invoice_payment(
  '22222222-2222-4222-8222-222222222222',
  'receipt','cash',200,now(),true,null,'local capability test'
);

-- A caller-settable settlement GUC must not authorize a direct status change.
do $test$
begin
  perform set_config('app.allow_invoice_settlement','on',true);
  begin
    update public.invoices set status='posted'
    where id='22222222-2222-4222-8222-222222222222';
    raise exception 'direct_settlement_transition_was_not_rejected';
  exception when sqlstate '42501' then
    null;
  end;
end;
$test$;

-- Authenticated users must not invoke mutation cores directly; public RPC
-- wrappers below are the supported entry points.
do $test$
begin
  begin
    perform private.post_invoice_core('11111111-1111-4111-8111-111111111111');
    raise exception 'direct_post_core_was_not_rejected';
  exception when insufficient_privilege then null;
  end;
  begin
    perform private.record_invoice_payment_core(
      '22222222-2222-4222-8222-222222222222',
      'receipt','cash',1,now(),true,null,null
    );
    raise exception 'direct_payment_core_was_not_rejected';
  exception when insufficient_privilege then null;
  end;
  begin
    perform private.cancel_unpaid_posted_invoice_core(
      '11111111-1111-4111-8111-111111111111','forbidden direct call'
    );
    raise exception 'direct_cancel_core_was_not_rejected';
  exception when insufficient_privilege then null;
  end;
  begin
    perform private.reverse_invoice_payment_core(
      '55555555-5555-4555-8555-555555555555','forbidden direct call'
    );
    raise exception 'direct_payment_reversal_core_was_not_rejected';
  exception when insufficient_privilege then null;
  end;
end;
$test$;

-- Authenticated users must not call the internal settlement mutator directly.
-- Trusted SECURITY DEFINER payment/check workflows above still call it as owner.
do $test$
begin
  begin
    perform private.recalculate_invoice_settlement(
      '22222222-2222-4222-8222-222222222222'
    );
    raise exception 'direct_settlement_recalc_was_not_rejected';
  exception when insufficient_privilege then
    null;
  end;
end;
$test$;

reset role;

do $assert$
declare
  v_status text;
  v_stock numeric;
  v_original integer;
  v_reversal integer;
begin
  select status into v_status from public.invoices
  where id='11111111-1111-4111-8111-111111111111';
  if v_status <> 'cancelled' then raise exception 'legitimate_cancel_failed'; end if;

  select status into v_status from public.invoices
  where id='22222222-2222-4222-8222-222222222222';
  if v_status <> 'settled' then raise exception 'legitimate_settlement_failed'; end if;

  select coalesce(sum(quantity_delta),0) into v_stock
  from public.stock_movements
  where store_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and product_id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    and deleted_at is null;
  if v_stock <> 4 then raise exception 'stock_ledger_mismatch_after_post_cancel_post: %',v_stock; end if;

  select count(*) into v_original from public.stock_movements
  where source_type='invoice' and source_id='11111111-1111-4111-8111-111111111111';
  select count(*) into v_reversal from public.stock_movements
  where source_type='invoice_reversal' and source_id='11111111-1111-4111-8111-111111111111';
  if v_original <> 2 or v_reversal <> 1 then
    raise exception 'invoice_stock_reversal_rows_missing';
  end if;
  if (select quantity_delta from public.stock_movements
      where source_type='invoice_reversal'
        and source_id='11111111-1111-4111-8111-111111111111') <> 2
     or (select cost_amount_toman from public.stock_movements
      where source_type='invoice_reversal'
        and source_id='11111111-1111-4111-8111-111111111111') <> 35 then
    raise exception 'invoice_reversal_did_not_preserve_aggregated_exact_cost';
  end if;
end;
$assert$;

-- Cancellation must acquire the same stable product-row locks as all other
-- stock mutation paths before it reads the ledger to validate a reversal.
do $lock_assert$
declare
  v_def text;
  v_lock_pos integer;
  v_check_pos integer;
begin
  v_def:=lower(pg_get_functiondef(
    'private.cancel_unpaid_posted_invoice_core(uuid,text)'::regprocedure
  ));
  v_lock_pos:=position('perform 1' in v_def);
  v_check_pos:=position('select coalesce(sum(quantity_delta),0)' in v_def);
  if v_lock_pos=0 or v_check_pos=0 or v_lock_pos>=v_check_pos then
    raise exception 'invoice_cancellation_must_lock_products_before_stock_validation';
  end if;
  if position('for update' in substring(v_def from v_lock_pos for v_check_pos-v_lock_pos))=0 then
    raise exception 'invoice_cancellation_product_lock_missing';
  end if;
end;
$lock_assert$;

select 'invoice transition capability tests passed' as result;

rollback;
