\set ON_ERROR_STOP on
-- Fixtures for authenticated PostgREST tests on disposable local Supabase only.
set session_replication_role = replica;

insert into public.stores(id,name,owner_user_id)
values ('abababab-abab-4bab-8bab-abababababab','Invoice PostgREST API test', :'user_id'::uuid)
on conflict (id) do update set owner_user_id=excluded.owner_user_id;

insert into public.store_members(store_id,user_id,role)
values ('abababab-abab-4bab-8bab-abababababab', :'user_id'::uuid,'owner')
on conflict (store_id,user_id) do update set role='owner',deleted_at=null;

insert into public.products(
  id,store_id,name,unit_name,purchase_price_toman,sale_price_toman,revision
) values (
  'ebebebeb-ebeb-4beb-8beb-ebebebebebeb',
  'abababab-abab-4bab-8bab-abababababab',
  'PostgREST test item','عدد',10,100,1
) on conflict (id) do nothing;

insert into public.stock_movements(
  id,store_id,product_id,movement_type,quantity_delta,unit_cost_toman,
  source_type,source_id,created_by
) values (
  'fbfbfbfb-fbfb-4bfb-8bfb-fbfbfbfbfbfb',
  'abababab-abab-4bab-8bab-abababababab',
  'ebebebeb-ebeb-4beb-8beb-ebebebebebeb',
  'opening',20,10,'test_fixture',
  '9b9b9b9b-9b9b-49b9-89b9-9b9b9b9b9b9b',
  :'user_id'::uuid
) on conflict (id) do nothing;

insert into public.invoices(
  id,store_id,invoice_kind,internal_number,subtotal_toman,discount_toman,total_toman,status,created_by
) values
('51111111-5111-4111-8111-511111111111','abababab-abab-4bab-8bab-abababababab','sale','API-POST',100,0,100,'draft',:'user_id'::uuid),
('52222222-5222-4222-8222-522222222222','abababab-abab-4bab-8bab-abababababab','sale','API-PAY',200,0,200,'draft',:'user_id'::uuid),
('53333333-5333-4333-8333-533333333333','abababab-abab-4bab-8bab-abababababab','sale','API-CANCEL',300,0,300,'draft',:'user_id'::uuid)
on conflict (id) do nothing;

insert into public.invoice_items(
  id,store_id,invoice_id,product_id,product_name_snapshot,quantity,
  unit_name_snapshot,unit_price_toman,unit_cost_toman,line_discount_toman,line_total_toman
) values
('54444444-5444-4444-8444-544444444441','abababab-abab-4bab-8bab-abababababab','51111111-5111-4111-8111-511111111111','ebebebeb-ebeb-4beb-8beb-ebebebebebeb','PostgREST test item',1,'عدد',100,10,0,100),
('54444444-5444-4444-8444-544444444442','abababab-abab-4bab-8bab-abababababab','52222222-5222-4222-8222-522222222222','ebebebeb-ebeb-4beb-8beb-ebebebebebeb','PostgREST test item',2,'عدد',100,10,0,200),
('54444444-5444-4444-8444-544444444443','abababab-abab-4bab-8bab-abababababab','53333333-5333-4333-8333-533333333333','ebebebeb-ebeb-4beb-8beb-ebebebebebeb','PostgREST test item',3,'عدد',100,10,0,300)
on conflict (id) do nothing;

set session_replication_role = origin;
