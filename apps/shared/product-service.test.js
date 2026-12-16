import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProductFields, findMatchingLegacyProduct, toLegacyProductRecord } from './product-service.js';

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
