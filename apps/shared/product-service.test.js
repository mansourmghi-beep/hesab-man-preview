import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProductFields, prepareStockMutation } from './product-service.js';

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


test('prepares an opening stock command with a cost snapshot and stable UUID identity', () => {
  const context = {
    storeId: 'a2b3c4d5-1111-4222-8333-123456789abc',
    deviceId: 'b2b3c4d5-1111-4222-8333-123456789abc',
    userId: 'c2b3c4d5-1111-4222-8333-123456789abc',
    role: 'owner'
  };
  const id = 'd2b3c4d5-1111-4222-8333-123456789abc';
  const mutation = prepareStockMutation(context, id, {
    action: 'opening',
    quantity: 3,
    unitCostToman: '۱۲۵۰',
    notes: 'موجودی افتتاحیه',
    commandId: 'e2b3c4d5-1111-4222-8333-123456789abc'
  });
  assert.equal(mutation.entityTable, 'stock_commands');
  assert.equal(mutation.entityId, mutation.commandId);
  assert.equal(mutation.payload.id, mutation.commandId);
  assert.equal(mutation.payload.product_id, id);
  assert.equal(mutation.payload.unit_cost_toman, 1250);
});

test('adjustment out uses server weighted-average cost and never sends a client cost', () => {
  const context = {
    storeId: 'a2b3c4d5-1111-4222-8333-123456789abc',
    deviceId: 'b2b3c4d5-1111-4222-8333-123456789abc',
    userId: 'c2b3c4d5-1111-4222-8333-123456789abc',
    role: 'owner'
  };
  const mutation = prepareStockMutation(context, 'd2b3c4d5-1111-4222-8333-123456789abc', {
    action: 'adjustment_out',
    quantity: 1.5,
    unitCostToman: 999999,
    notes: 'اصلاح موجودی',
    commandId: 'e2b3c4d5-1111-4222-8333-123456789abc'
  });
  assert.equal(mutation.payload.quantity, 1.5);
  assert.equal(mutation.payload.unit_cost_toman, null);
});

test('rejects invalid stock actions, quantity precision and missing reason', () => {
  const context = {
    storeId: 'a2b3c4d5-1111-4222-8333-123456789abc',
    deviceId: 'b2b3c4d5-1111-4222-8333-123456789abc',
    userId: 'c2b3c4d5-1111-4222-8333-123456789abc',
    role: 'owner'
  };
  const productId = 'd2b3c4d5-1111-4222-8333-123456789abc';
  assert.throws(() => prepareStockMutation(context, productId, {
    action: 'sale', quantity: 1, notes: 'x'
  }), /invalid_stock_action/);
  assert.throws(() => prepareStockMutation(context, productId, {
    action: 'opening', quantity: 1.0001, unitCostToman: 1, notes: 'x'
  }), /max_3_decimal_places/);
  assert.throws(() => prepareStockMutation(context, productId, {
    action: 'opening', quantity: 1, unitCostToman: 1, notes: ''
  }), /reason_required/);
});
