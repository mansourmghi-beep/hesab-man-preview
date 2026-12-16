/**
 * Offline-first product catalog service shared by mobile and desktop.
 * Product rows and their opening/adjustment stock commands are persisted
 * atomically in the local repository and outbox.
 */
import { parseToman } from '../../packages/accounting-core/money.js';
import { createSyncUuid } from './sync-queue.js';
import { getOrCreateLegacyUuid } from './legacy-id-map.js';
import {
  getLocalEntity,
  listLocalEntities,
  saveLocalEntity,
  saveLocalEntityBatch
} from './offline-repository.js';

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

function normalizeQuantity(value, field = 'stock_quantity') {
  const quantity = Number(value ?? 0);
  if (!Number.isFinite(quantity) || quantity < 0 || quantity > 999999999999) {
    throw new RangeError(field + '_invalid');
  }
  const rounded = Math.round(quantity * 1000) / 1000;
  if (Math.abs(quantity - rounded) > 1e-8) throw new RangeError(field + '_max_3_decimal_places');
  return rounded;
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

function productPayload(storeId, id, fields) {
  return Object.freeze({ id, store_id: storeId, ...fields });
}

export function prepareStockMutation(context, productId, {
  action,
  quantity,
  unitCostToman = null,
  notes,
  commandId = createSyncUuid(),
  createdAt
} = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const id = requiredText(productId, 'product_id');
  if (!['opening', 'adjustment_in', 'adjustment_out'].includes(action)) {
    throw new TypeError('invalid_stock_action');
  }
  const qty = normalizeQuantity(quantity, 'stock_quantity');
  if (qty <= 0) throw new RangeError('stock_quantity_must_be_positive');
  const note = requiredText(notes, 'stock_adjustment_reason');
  const cost = action === 'adjustment_out' ? null : parseToman(unitCostToman);
  if (action !== 'adjustment_out' && cost < 0) throw new RangeError('stock_cost_must_be_non_negative');

  const payload = Object.freeze({
    id: commandId,
    store_id: storeId,
    action,
    product_id: id,
    quantity: qty,
    unit_cost_toman: cost,
    notes: note
  });
  return Object.freeze({
    context,
    entityTable: 'stock_commands',
    entityId: commandId,
    commandId,
    operation: 'insert',
    baseRevision: 0,
    createdAt,
    payload
  });
}

function stockTotals(movements, pendingCommands, productId) {
  let quantity = 0;
  for (const record of movements) {
    const payload = record.payload || {};
    if (String(payload.product_id) !== String(productId)) continue;
    quantity += Number(payload.quantity_delta || 0);
  }
  for (const record of pendingCommands) {
    if (!record.pendingSync) continue;
    const payload = record.payload || {};
    if (String(payload.product_id) !== String(productId)) continue;
    const qty = Number(payload.quantity || 0);
    if (payload.action === 'opening' || payload.action === 'adjustment_in') quantity += qty;
    if (payload.action === 'adjustment_out') quantity -= qty;
  }
  return Math.round(quantity * 1000) / 1000;
}

export async function getProductStock(context, productId, { db } = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const [movements, pendingCommands] = await Promise.all([
    listLocalEntities({ storeId, entityTable: 'stock_movements' }, { db }),
    listLocalEntities({ storeId, entityTable: 'stock_commands' }, { db })
  ]);
  const quantity = stockTotals(movements, pendingCommands, productId);
  if (quantity < -1e-8) throw new Error('local_stock_would_be_negative');
  return Math.max(0, quantity);
}

export async function createProduct(context, input, {
  db,
  id = createSyncUuid(),
  commandId,
  stockCommandId,
  initialStock = input?.stock ?? input?.initialStock ?? 0,
  openingUnitCostToman = input?.opening_unit_cost_toman ?? input?.buyPrice ?? input?.purchase_price_toman,
  localMetadata = {}
} = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const fields = normalizeProductFields(input);
  const payload = productPayload(storeId, id, fields);
  const createdAt = new Date().toISOString();
  const mutations = [{
    context,
    entityTable: 'products',
    entityId: id,
    operation: 'insert',
    baseRevision: 0,
    commandId,
    createdAt,
    payload,
    localMetadata
  }];
  const quantity = normalizeQuantity(initialStock, 'initial_stock');
  if (quantity > 0) {
    mutations.push(prepareStockMutation(context, id, {
      action: 'opening',
      quantity,
      unitCostToman: openingUnitCostToman ?? fields.purchase_price_toman,
      notes: 'موجودی افتتاحیه',
      commandId: stockCommandId || createSyncUuid(),
      createdAt: new Date(Date.parse(createdAt) + 1).toISOString()
    }));
  }
  const results = await saveLocalEntityBatch(mutations, { db });
  return Object.freeze({
    product: results[0],
    stockCommand: results[1] || null,
    productId: id
  });
}

export async function updateProduct(context, productId, changes, {
  db, commandId, localMetadata
} = {}) {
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
    payload,
    localMetadata: localMetadata ?? current.localMetadata
  }, { db });
}

export async function adjustProductStock(context, productId, {
  direction,
  quantity,
  unitCostToman = null,
  notes
} = {}, { db, commandId } = {}) {
  const id = requiredText(productId, 'product_id');
  const current = await getLocalEntity({
    storeId: context.storeId,
    entityTable: 'products',
    entityId: id
  }, { db });
  if (!current) throw new Error('product_not_found');
  const qty = normalizeQuantity(quantity);
  if (qty <= 0) throw new RangeError('stock_quantity_must_be_positive');
  const stock = await getProductStock(context, id, { db });
  if (direction === 'out' && qty > stock) throw new RangeError('insufficient_local_stock');
  const action = direction === 'in' ? 'adjustment_in' : direction === 'out' ? 'adjustment_out' : null;
  const mutation = prepareStockMutation(context, id, {
    action,
    quantity: qty,
    unitCostToman,
    notes,
    commandId
  });
  const result = await saveLocalEntity(mutation, { db });
  return Object.freeze({ ...result, stockAfter: stock + (direction === 'in' ? qty : -qty) });
}

export async function upsertLegacyProduct(context, legacyProduct, { db } = {}) {
  const legacyId = requiredText(legacyProduct?.id, 'legacy_product_id');
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const id = legacyProduct.cloudId || await getOrCreateLegacyUuid(storeId, 'products', legacyId, { db });
  const current = await getLocalEntity({
    storeId,
    entityTable: 'products',
    entityId: id,
    includeDeleted: true
  }, { db });
  const localMetadata = {
    legacyId: legacyProduct.legacyId ?? (legacyProduct.cloudId ? null : legacyId),
    categoryName: optionalText(legacyProduct.category ?? legacyProduct.categoryName)
  };

  if (!current) {
    return createProduct(context, legacyProduct, {
      db,
      id,
      initialStock: legacyProduct.stock ?? 0,
      openingUnitCostToman: legacyProduct.buyPrice ?? legacyProduct.purchase_price_toman ?? 0,
      localMetadata
    });
  }

  if (current.deleted) throw new Error('legacy_product_already_archived');
  const previousStock = await getProductStock(context, id, { db });
  const fields = normalizeProductFields(legacyProduct);
  const fieldsChanged = JSON.stringify(fields) !== JSON.stringify({
    name: current.payload.name,
    category_id: current.payload.category_id ?? null,
    sku: current.payload.sku ?? null,
    barcode: current.payload.barcode ?? null,
    description: current.payload.description ?? null,
    unit_name: current.payload.unit_name,
    purchase_price_toman: current.payload.purchase_price_toman,
    sale_price_toman: current.payload.sale_price_toman,
    photo_path: current.payload.photo_path ?? null,
    is_active: current.payload.is_active !== false
  });
  const updated = fieldsChanged
    ? await updateProduct(context, id, fields, { db, localMetadata })
    : Object.freeze({ entity: current, duplicate: true });
  const targetStock = normalizeQuantity(legacyProduct.stock ?? previousStock, 'legacy_stock');
  const delta = Math.round((targetStock - previousStock) * 1000) / 1000;
  let stockCommand = null;
  if (delta > 0) {
    stockCommand = await adjustProductStock(context, id, {
      direction: 'in',
      quantity: delta,
      unitCostToman: fields.purchase_price_toman,
      notes: 'اصلاح موجودی هنگام انتقال از نسخه محلی'
    }, { db });
  } else if (delta < 0) {
    stockCommand = await adjustProductStock(context, id, {
      direction: 'out',
      quantity: Math.abs(delta),
      notes: 'اصلاح موجودی هنگام انتقال از نسخه محلی'
    }, { db });
  }
  return Object.freeze({ product: updated, stockCommand, productId: id });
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
  });
  return saveLocalEntity({
    context,
    entityTable: 'products',
    entityId: id,
    operation: 'delete',
    baseRevision: current.entityRevision,
    commandId,
    payload,
    localMetadata: current.localMetadata
  }, { db });
}

export async function listProducts(context, { db, includeInactive = false } = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const [records, movements, pendingCommands] = await Promise.all([
    listLocalEntities({ storeId, entityTable: 'products', includeDeleted: false }, { db }),
    listLocalEntities({ storeId, entityTable: 'stock_movements' }, { db }),
    listLocalEntities({ storeId, entityTable: 'stock_commands' }, { db })
  ]);
  return Object.freeze(records
    .filter(record => includeInactive || record.payload.is_active !== false)
    .map(record => Object.freeze({
      ...record.payload,
      stock: stockTotals(movements, pendingCommands, record.entityId),
      legacyId: record.localMetadata?.legacyId ?? null,
      categoryName: record.localMetadata?.categoryName ?? null,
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
  if (!record) return null;
  const stock = await getProductStock(context, productId, { db });
  return Object.freeze({
    ...record.payload,
    stock,
    legacyId: record.localMetadata?.legacyId ?? null,
    categoryName: record.localMetadata?.categoryName ?? null,
    entityRevision: record.entityRevision,
    syncState: record.syncState,
    pendingSync: record.pendingSync
  });
}

export async function searchProducts(context, query, options = {}) {
  const term = String(query ?? '').trim().toLocaleLowerCase();
  const products = await listProducts(context, options);
  if (!term) return products;
  return Object.freeze(products.filter(product =>
    [product.name, product.sku, product.barcode, product.description, product.categoryName]
      .some(value => String(value || '').toLocaleLowerCase().includes(term))
  ));
}
