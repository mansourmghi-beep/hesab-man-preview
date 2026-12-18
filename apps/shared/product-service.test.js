import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProductFields, findMatchingLegacyProduct, toLegacyProductRecord, isInventoryReconciliationError } from './product-service.js';

test('normalizes product fields to the strict Supabase sync payload shape', () => {
  const product = normalizeProductFields({
    name: 'مانتو',
    categoryId: null,
    sku: 'SKU-01',
    barcode: '6260000000000',
    description: 'توضیحات',
    unitName: 'عدد',
    purchasePriceToman: '۱٬۲۰۰٬۰۰۰',
    salePriceToman: '۱٬۵۰۰٬۰۰۰',
    photoPath: null
  });
  assert.deepEqual(Object.keys(product).sort(), [
    'barcode', 'category_id', 'description', 'is_active', 'name',
    'photo_path', 'purchase_price_toman', 'sale_price_toman', 'sku', 'unit_name'
  ].sort());
  assert.equal(product.purchase_price_toman, 1_200_000);
  assert.equal(product.sale_price_toman, 1_500_000);
  assert.equal(product.is_active, true);
});

test('defaults product unit and optional fields safely', () => {
  const product = normalizeProductFields({ name: 'کالای جدید' });
  assert.equal(product.unit_name, 'عدد');
  assert.equal(product.purchase_price_toman, 0);
  assert.equal(product.sale_price_toman, 0);
  assert.equal(product.category_id, null);
  assert.equal(product.is_active, true);
  assert.equal(product.barcode, null);
});

test('rejects empty names, invalid category IDs and negative prices', () => {
  assert.throws(() => normalizeProductFields({ name: ' ' }), /product_name_required/);
  assert.throws(() => normalizeProductFields({ name: 'کالا', categoryId: 'not-a-uuid' }), /invalid_product_category_id/);
  assert.throws(() => normalizeProductFields({ name: 'کالا', salePriceToman: -1 }), /negative/);
});

test('requires a boolean active flag', () => {
  assert.throws(() => normalizeProductFields({ name: 'کالا', isActive: 'yes' }), /must_be_boolean/);
});




test('matches cloud products to existing local rows by cloud UUID or local legacy ID', () => {
  const local = [{ id: 12, cloudId: 'cloud-1' }, { id: 13 }];
  assert.equal(findMatchingLegacyProduct(local, { id: 'cloud-1' }), local[0]);
  assert.equal(findMatchingLegacyProduct(local, { id: 'cloud-2', legacyId: '13' }), local[1]);
  assert.equal(findMatchingLegacyProduct(local, { id: 'cloud-3' }), null);
});

test('maps normalized cloud product fields back to the legacy mobile product shape', () => {
  const mapped = toLegacyProductRecord({
    id: 'cloud-1', name: 'کالا', categoryName: 'لوازم',
    purchase_price_toman: 1200, sale_price_toman: 1800,
    stock: 4, description: 'توضیح', sku: 'SKU1',
    barcode: 'BC1', photo_path: null, is_active: true
  }, 42);
  assert.equal(mapped.id, 42);
  assert.equal(mapped.cloudId, 'cloud-1');
  assert.equal(mapped.buyPrice, 1200);
  assert.equal(mapped.salePrice, 1800);
  assert.equal(mapped.stock, 4);
  assert.equal(mapped.category, 'لوازم');
});

test('detects duplicate product identity by barcode or SKU, never by name alone', async () => {
  const { findDuplicateProductIdentity } = await import('./product-service.js');
  const existing = [
    { entityId: 'p-1', payload: { id: 'p-1', name: 'مانتو', sku: 'SKU-1', barcode: '6260001', is_active: true } }
  ];
  assert.equal(findDuplicateProductIdentity(existing, { name: 'مانتو دیگر' }), null);
  assert.equal(findDuplicateProductIdentity(existing, { name: 'کالای دیگر', barcode: '6260001' }).kind, 'barcode');
  assert.equal(findDuplicateProductIdentity(existing, { sku: 'SKU-1' }).kind, 'sku');
  assert.equal(findDuplicateProductIdentity(existing, { sku: 'SKU-1' }, 'p-1'), null);
  assert.equal(findDuplicateProductIdentity([...existing, { entityId: 'p-2', payload: { sku: 'SKU-2', barcode: null, is_active: false } }], { sku: 'SKU-2' }).kind, 'sku');
});


test('recognizes stock projection conflicts as product-scoped inventory reconciliation states', () => {
  assert.equal(isInventoryReconciliationError(new Error('stock_projection_needs_reconciliation')), true);
  assert.equal(isInventoryReconciliationError(new Error('stock_projection_checkpoint_missing')), true);
  assert.equal(isInventoryReconciliationError(new Error('some_unrelated_database_error')), false);
});
