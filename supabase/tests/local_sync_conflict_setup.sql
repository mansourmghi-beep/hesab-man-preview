\set ON_ERROR_STOP on

-- Synthetic identities and records: this file runs only against the disposable local PostgreSQL service.
-- Seed fixture rows without firing application audit/sync triggers. The actual sync RPCs below
-- run afterward with authenticated claims and all production triggers enabled.
INSERT INTO auth.users(id) VALUES
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

SET session_replication_role = replica;

INSERT INTO public.stores(id, name, owner_user_id)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Local sync concurrency test', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

INSERT INTO public.devices(id, store_id, user_id, device_label, platform)
VALUES
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'test-device-a', 'ios'),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'test-device-b', 'windows');

INSERT INTO public.products(
  id, store_id, name, unit_name, purchase_price_toman, sale_price_toman, revision
)
VALUES (
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'Initial product', 'عدد', 100, 150, 1
);

SET session_replication_role = origin;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', false);
SELECT set_config('request.jwt.claim.role', 'authenticated', false);

SELECT public.receive_sync_batch(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  jsonb_build_array(jsonb_build_object(
    'entity_table', 'products',
    'entity_id', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    'idempotency_key', 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    'operation', 'update',
    'base_revision', 1,
    'payload', jsonb_build_object(
      'id', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      'store_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'category_id', null,
      'name', 'Device A product edit',
      'sku', null,
      'barcode', null,
      'description', null,
      'unit_name', 'عدد',
      'purchase_price_toman', 110,
      'sale_price_toman', 160,
      'photo_path', null,
      'is_active', true
    )
  ))
);

SELECT public.receive_sync_batch(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  jsonb_build_array(jsonb_build_object(
    'entity_table', 'products',
    'entity_id', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    'idempotency_key', '11111111-1111-4111-8111-111111111111',
    'operation', 'update',
    'base_revision', 1,
    'payload', jsonb_build_object(
      'id', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      'store_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'category_id', null,
      'name', 'Device B product edit',
      'sku', null,
      'barcode', null,
      'description', null,
      'unit_name', 'عدد',
      'purchase_price_toman', 120,
      'sale_price_toman', 170,
      'photo_path', null,
      'is_active', true
    )
  ))
);

RESET ROLE;

-- Widen the overlap so the two independent workers contend for the same product row.
CREATE OR REPLACE FUNCTION public.__test_delay_product_update()
RETURNS trigger
LANGUAGE plpgsql
AS $test$
BEGIN
  PERFORM pg_sleep(0.5);
  RETURN NEW;
END;
$test$;

CREATE TRIGGER __test_delay_product_update
BEFORE UPDATE ON public.products
FOR EACH ROW
EXECUTE FUNCTION public.__test_delay_product_update();
