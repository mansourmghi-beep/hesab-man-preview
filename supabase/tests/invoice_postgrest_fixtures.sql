\set ON_ERROR_STOP on
-- Fixtures for authenticated PostgREST tests on disposable local Supabase only.
set session_replication_role = replica;

insert into public.stores(id,name,owner_user_id)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Invoice PostgREST API test', :'user_id'::uuid)
on conflict (id) do update set owner_user_id=excluded.owner_user_id;

insert into public.store_members(store_id,user_id,role)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', :'user_id'::uuid,'owner')
on conflict (store_id,user_id) do update set role='owner',deleted_at=null;

insert into public.products(
  id,store_id,name,unit_name,purchase_price_toman,sale_price_toman,revision
) values (
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'PostgREST test item','عدد',10,100,1
) on conflict (id) do nothing;

insert into public.stock_movements(
  id,store_id,product_id,movement_type,quantity_delta,unit_cost_toman,
  source_type,source_id,created_by
) values (
  'ffffffff-ffff-4fff-8fff-ffffffffffff',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  'opening',20,10,'test_fixture',
  '99999999-9999-4999-8999-999999999999',
  :'user_id'::uuid
) on conflict (id) do nothing;

insert into public.invoices(
  id,store_id,invoice_kind,internal_number,subtotal_toman,discount_toman,total_toman,status,created_by
) values
('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','sale','API-POST',100,0,100,'draft',:'user_id'::uuid),
('22222222-2222-4222-8222-222222222222','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','sale','API-PAY',200,0,200,'draft',:'user_id'::uuid),
('33333333-3333-4333-8333-333333333333','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','sale','API-CANCEL',300,0,300,'draft',:'user_id'::uuid)
on conflict (id) do nothing;

insert into public.invoice_items(
  id,store_id,invoice_id,product_id,product_name_snapshot,quantity,
  unit_name_snapshot,unit_price_toman,unit_cost_toman,line_discount_toman,line_total_toman
) values
('44444444-4444-4444-8444-444444444441','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','PostgREST test item',1,'عدد',100,10,0,100),
('44444444-4444-4444-8444-444444444442','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','22222222-2222-4222-8222-222222222222','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','PostgREST test item',2,'عدد',100,10,0,200),
('44444444-4444-4444-8444-444444444443','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','33333333-3333-4333-8333-333333333333','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','PostgREST test item',3,'عدد',100,10,0,300)
on conflict (id) do nothing;

set session_replication_role = origin;
