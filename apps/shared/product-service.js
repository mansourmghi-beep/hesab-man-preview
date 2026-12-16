/**
 * Offline-first product catalog service shared by mobile and desktop.
 * It writes to the revisioned local repository and outbox atomically.
 */
import { parseToman } from '../../packages/accounting-core/money.js';
import { createSyncUuid } from './sync-queue.js';
import { getLocalEntity, listLocalEntities, saveLocalEntity } from './offline-repository.js';

function optionalText(value) {
  const result = String(value ?? '').trim();
  return result || null;
}

function requiredText(value, field) {
  const result = String(value ?? '').trim();
  if (!result) throw new TypeError(field + '_required');
  return result;
}

function normalizeCategoryId(value) {
  const id = optionalText(value);
  if (!id) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new TypeError('invalid_product_category_id');
  }
  return id;
}

export function normalizeProductFields(input = {}) {
  const name = requiredText(input.name, 'product_name');
  const unitName = optionalText(input.unit_name ?? input.unitName) || 'عدد';
  const purchasePrice = parseToman(input.purchase_price_toman ?? input.purchasePriceToman ?? input.buyPrice ?? 0);
  const salePrice = parseToman(input.sale_price_toman ?? input.salePriceToman ?? input.salePrice ?? 0);
  if (purchasePrice < 0 || salePrice < 0) throw new RangeError('product_prices_must_be_non_negative');
  const isActive = input.is_active ?? input.isActive ?? true;
  if (typeof isActive !== 'boolean') throw new TypeError('product_is_active_must_be_boolean');

  return Object.freeze({
    name,
    category_id: normalizeCategoryId(input.category_id ?? input.categoryId),
    sku: optionalText(input.sku),
    barcode: optionalText(input.barcode),
    description: optionalText(input.description),
    unit_name: unitName,
    purchase_price_toman: purchasePrice,
    sale_price_toman: salePrice,
    photo_path: optionalText(input.photo_path ?? input.photoPath),
    is_active: isActive
  });
}

function productPayload(storeId, id, fields, extra = {}) {
  return Object.freeze({
    id,
    store_id: storeId,
    ...fields,
    ...extra
  });
}

export async function createProduct(context, input, { db, id = createSyncUuid(), commandId } = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const fields = normalizeProductFields(input);
  const payload = productPayload(storeId, id, fields);
  return saveLocalEntity({
    context,
    entityTable: 'products',
    entityId: id,
    operation: 'insert',
    baseRevision: 0,
    commandId,
    payload
  }, { db });
}

export async function updateProduct(context, productId, changes, { db, commandId } = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const id = requiredText(productId, 'product_id');
  const current = await getLocalEntity({
    storeId,
    entityTable: 'products',
    entityId: id,
    includeDeleted: true
  }, { db });
  if (!current) throw new Error('product_not_found');
  if (current.deleted) throw new Error('product_already_archived');

  const fields = normalizeProductFields({ ...current.payload, ...(changes || {}) });
  const payload = productPayload(storeId, id, fields);
  return saveLocalEntity({
    context,
    entityTable: 'products',
    entityId: id,
    operation: 'update',
    baseRevision: current.entityRevision,
    commandId,
    payload
  }, { db });
}

export async function archiveProduct(context, productId, { db, commandId } = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const id = requiredText(productId, 'product_id');
  const current = await getLocalEntity({
    storeId,
    entityTable: 'products',
    entityId: id,
    includeDeleted: true
  }, { db });
  if (!current) throw new Error('product_not_found');
  if (current.deleted) return Object.freeze({ entity: current, duplicate: true });

  const payload = productPayload(storeId, id, {
    ...current.payload,
    is_active: false
  }, { deleted_at: new Date().toISOString() });
  return saveLocalEntity({
    context,
    entityTable: 'products',
    entityId: id,
    operation: 'delete',
    baseRevision: current.entityRevision,
    commandId,
    payload
  }, { db });
}

export async function listProducts(context, { db, includeInactive = false } = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const records = await listLocalEntities({
    storeId,
    entityTable: 'products',
    includeDeleted: false
  }, { db });
  return Object.freeze(records
    .filter(record => includeInactive || record.payload.is_active !== false)
    .map(record => Object.freeze({
      ...record.payload,
      entityRevision: record.entityRevision,
      syncState: record.syncState,
      pendingSync: record.pendingSync
    })));
}

export async function findProduct(context, productId, { db } = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const record = await getLocalEntity({
    storeId,
    entityTable: 'products',
    entityId: requiredText(productId, 'product_id')
  }, { db });
  return record ? Object.freeze({
    ...record.payload,
    entityRevision: record.entityRevision,
    syncState: record.syncState,
    pendingSync: record.pendingSync
  }) : null;
}

export async function searchProducts(context, query, options = {}) {
  const term = String(query ?? '').trim().toLocaleLowerCase();
  const products = await listProducts(context, options);
  if (!term) return products;
  return Object.freeze(products.filter(product =>
    [product.name, product.sku, product.barcode, product.description]
      .some(value => String(value || '').toLocaleLowerCase().includes(term))
  ));
}
