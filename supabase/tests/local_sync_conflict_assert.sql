\set ON_ERROR_STOP on

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', false);
SELECT set_config('request.jwt.claim.role', 'authenticated', false);

-- Replaying the same idempotency key must return the original inbox item, not create another one.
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

RESET ROLE;

DO $assert$
DECLARE
  v_applied integer;
  v_conflicts integer;
  v_revision bigint;
  v_product_name text;
  v_client jsonb;
  v_server jsonb;
  v_inbox_count integer;
BEGIN
  SELECT count(*) FILTER (WHERE status = 'applied'),
         count(*) FILTER (WHERE status = 'conflict')
    INTO v_applied, v_conflicts
  FROM public.sync_inbox
  WHERE store_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    AND entity_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

  IF v_applied <> 1 OR v_conflicts <> 1 THEN
    RAISE EXCEPTION 'expected exactly one applied and one conflict inbox item; got applied %, conflict %', v_applied, v_conflicts;
  END IF;

  SELECT revision, name INTO v_revision, v_product_name
  FROM public.products
  WHERE id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

  IF v_revision <> 2 THEN
    RAISE EXCEPTION 'expected product revision 2, got %', v_revision;
  END IF;

  SELECT client_payload, server_payload INTO v_client, v_server
  FROM public.sync_conflicts
  WHERE store_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    AND entity_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    AND status = 'open';

  IF v_client IS NULL OR v_server IS NULL THEN
    RAISE EXCEPTION 'conflict must preserve both client and server payloads';
  END IF;
  IF v_client->>'name' = v_server->>'name' THEN
    RAISE EXCEPTION 'client and server conflict snapshots unexpectedly match';
  END IF;
  IF v_server->>'name' <> v_product_name THEN
    RAISE EXCEPTION 'server conflict snapshot does not match the winning product row';
  END IF;

  SELECT count(*) INTO v_inbox_count
  FROM public.sync_inbox
  WHERE store_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    AND entity_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

  IF v_inbox_count <> 2 THEN
    RAISE EXCEPTION 'idempotent replay created a duplicate inbox row; count %', v_inbox_count;
  END IF;
END;
$assert$;

DROP TRIGGER IF EXISTS __test_delay_product_update ON public.products;
DROP FUNCTION IF EXISTS public.__test_delay_product_update();

SELECT 'local_two_device_conflict_e2e_passed' AS result;
