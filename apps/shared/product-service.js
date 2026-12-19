/**
 * Offline-first product catalog service shared by mobile and desktop.
 * Product records and initial stock commands are persisted atomically.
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
import {
  prepareStockCommand,
  createStockCommand,
  getProductInventory
} from './stock-service.js';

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
function stockValue(value, field = 'stock_quantity') {
  const quantity = Number(value ?? 0);
  if (!Number.isFinite(quantity) || quantity < 0 || quantity > 999999999999) {
    throw new RangeError(field + '_invalid');
  }
  const rounded = Math.round(quantity * 1000) / 1000;
  if (Math.abs(quantity - rounded) > 1e-8) throw new RangeError(field + '_max_3_decimal_places');
  return rounded;
}

export function findMatchingLegacyProduct(products, cloudProduct) {
  if (!Array.isArray(products) || !cloudProduct?.id) return null;
  const byCloudId = products.find(product => String(product.cloudId || '') === String(cloudProduct.id));
  if (byCloudId) return byCloudId;
  if (cloudProduct.legacyId !== undefined && cloudProduct.legacyId !== null) {
    return products.find(product => String(product.id) === String(cloudProduct.legacyId)) || null;
  }
  return null;
}

export function toLegacyProductRecord(cloudProduct, localId, existing = null) {
  if (!cloudProduct || !cloudProduct.id) throw new TypeError('cloud_product_required');
  const id = existing?.id ?? localId;
  if (id === undefined || id === null) throw new TypeError('local_product_id_required');
  return Object.freeze({
    ...(existing || {}),
    id,
    cloudId: cloudProduct.id,
    name: String(cloudProduct.name || ''),
    category: String(cloudProduct.categoryName || existing?.category || ''),
    buyPrice: Number(cloudProduct.purchase_price_toman || 0),
    salePrice: Number(cloudProduct.sale_price_toman || 0),
    stock: Number(cloudProduct.stock || 0),
    description: String(cloudProduct.description || ''),
    sku: cloudProduct.sku ?? existing?.sku ?? null,
    barcode: cloudProduct.barcode ?? existing?.barcode ?? null,
    photoPath: cloudProduct.photo_path ?? existing?.photoPath ?? null,
    isActive: cloudProduct.is_active !== false
  });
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
function localProductMutation(context, id, fields, operation, baseRevision, {
  commandId, createdAt, localMetadata
} = {}) {
  return {
    context,
    entityTable: 'products',
    entityId: id,
    operation,
    baseRevision,
    commandId,
    createdAt,
    payload: productPayload(context.storeId, id, fields),
    localMetadata
  };
}
function stockMutationInput(context, productId, options) {
  const stock = prepareStockCommand({ context, productId, ...options });
  return {
    context,
    entityTable: stock.entityTable,
    entityId: stock.entityId,
    operation: stock.operation,
    baseRevision: stock.baseRevision,
    commandId: stock.commandId,
    createdAt: options.createdAt,
    payload: stock.payload
  };
}

export function findDuplicateProductIdentity(products, candidate = {}, excludeId = null) {
  const sku = optionalText(candidate.sku);
  const barcode = optionalText(candidate.barcode);
  if (!sku && !barcode) return null;
  for (const record of Array.isArray(products) ? products : []) {
    const row = record?.payload || record;
    const id = record?.entityId ?? row?.id;
    if (!row || record?.deleted || row.deleted_at || String(id) === String(excludeId ?? '')) continue;
    if (barcode && optionalText(row.barcode) === barcode) return Object.freeze({ kind: 'barcode', product: record });
    if (sku && optionalText(row.sku) === sku) return Object.freeze({ kind: 'sku', product: record });
  }
  return null;
}

function assertNoDuplicateProductIdentity(products, candidate, excludeId = null) {
  const duplicate = findDuplicateProductIdentity(products, candidate, excludeId);
  if (duplicate) throw new Error(duplicate.kind === 'barcode' ? 'product_barcode_exists' : 'product_sku_exists');
}

function categoryNameKey(value) {
  return String(value ?? '').trim().normalize('NFKC').toLocaleLowerCase('fa');
}

function normalizeCategoryName(value) {
  const name=String(value ?? '').trim().normalize('NFKC');
  if(!name)return null;
  if(name.length>120)throw new RangeError('product_category_name_too_long');
  return name;
}

function categoryPayload(storeId,id,name,sortOrder=0) {
  return Object.freeze({id,store_id:storeId,name,sort_order:sortOrder,deleted_at:null});
}

export async function listProductCategories(context,{db}={}) {
  const storeId=requiredText(context?.storeId,'context_store_id');
  const rows=await listLocalEntities({storeId,entityTable:'product_categories'}, {db});
  return Object.freeze(rows.filter(row=>!row.deleted&&!row.payload.deleted_at)
    .map(row=>Object.freeze({...row.payload,entityRevision:row.entityRevision,syncState:row.syncState,pendingSync:row.pendingSync}))
    .sort((a,b)=>Number(a.sort_order||0)-Number(b.sort_order||0)||String(a.name).localeCompare(String(b.name),'fa')));
}

export async function ensureProductCategory(context,name,{db}={}) {
  const normalized=normalizeCategoryName(name);
  if(!normalized)return null;
  const storeId=requiredText(context?.storeId,'context_store_id');
  const categories=await listProductCategories(context,{db});
  const existing=categories.find(item=>categoryNameKey(item.name)===categoryNameKey(normalized));
  if(existing)return existing.id;
  const id=createSyncUuid();
  await saveLocalEntity({
    context,entityTable:'product_categories',entityId:id,operation:'insert',baseRevision:0,
    payload:categoryPayload(storeId,id,normalized,categories.length)
  },{db});
  return id;
}

export async function renameProductCategory(context,categoryId,newName,{db}={}) {
  const storeId=requiredText(context?.storeId,'context_store_id');
  const id=requiredText(categoryId,'product_category_id');
  const name=normalizeCategoryName(newName);
  if(!name)throw new TypeError('product_category_name_required');
  const rows=await listLocalEntities({storeId,entityTable:'product_categories',includeDeleted:true},{db});
  const current=rows.find(row=>String(row.entityId)===id);
  if(!current||current.deleted||current.payload.deleted_at)throw new Error('product_category_not_found');
  const duplicate=rows.find(row=>!row.deleted&&String(row.entityId)!==id&&categoryNameKey(row.payload.name)===categoryNameKey(name));
  if(duplicate)throw new Error('product_category_name_exists');
  return saveLocalEntity({
    context,entityTable:'product_categories',entityId:id,operation:'update',
    baseRevision:current.entityRevision,
    payload:categoryPayload(storeId,id,name,Number(current.payload.sort_order||0))
  },{db});
}

export async function renameProductCategoryByName(context,oldName,newName,{db}={}) {
  const categories=await listProductCategories(context,{db});
  const current=categories.find(item=>categoryNameKey(item.name)===categoryNameKey(oldName));
  if(!current)throw new Error('product_category_not_found');
  return renameProductCategory(context,current.id,newName,{db});
}

export async function archiveProductCategory(context,categoryId,{db}={}) {
  const storeId=requiredText(context?.storeId,'context_store_id');
  const id=requiredText(categoryId,'product_category_id');
  const rows=await listLocalEntities({storeId,entityTable:'product_categories',includeDeleted:true},{db});
  const current=rows.find(row=>String(row.entityId)===id);
  if(!current||current.deleted||current.payload.deleted_at)return Object.freeze({duplicate:true});
  return saveLocalEntity({
    context,entityTable:'product_categories',entityId:id,operation:'delete',
    baseRevision:current.entityRevision,
    payload:categoryPayload(storeId,id,current.payload.name,Number(current.payload.sort_order||0))
  },{db});
}

export async function archiveProductCategoryByName(context,name,{db}={}) {
  const categories=await listProductCategories(context,{db});
  const category=categories.find(item=>categoryNameKey(item.name)===categoryNameKey(name));
  if(!category)return Object.freeze({duplicate:true});
  return archiveProductCategory(context,category.id,{db});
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
  const existingProducts = await listLocalEntities({ storeId, entityTable: 'products' }, { db });
  assertNoDuplicateProductIdentity(existingProducts, input, id);
  const categoryId = Object.prototype.hasOwnProperty.call(input || {},'category_id') || Object.prototype.hasOwnProperty.call(input || {},'categoryId')
    ? (input.category_id ?? input.categoryId ?? null)
    : await ensureProductCategory(context,input?.categoryName ?? input?.category ?? localMetadata.categoryName,{db});
  const fields = normalizeProductFields({ ...input, category_id: categoryId });
  const createdAt = new Date().toISOString();
  const mutations = [localProductMutation(context, id, fields, 'insert', 0, {
    commandId, createdAt, localMetadata
  })];
  const quantity = stockValue(initialStock, 'initial_stock');
  if (quantity > 0) {
    mutations.push(stockMutationInput(context, id, {
      action: 'opening',
      quantity,
      unitCostToman: openingUnitCostToman ?? fields.purchase_price_toman,
      notes: null,
      commandId: stockCommandId || createSyncUuid(),
      createdAt: new Date(Date.parse(createdAt) + 1).toISOString()
    }));
  }
  const results = await saveLocalEntityBatch(mutations, { db });
  return Object.freeze({
    product: results[0],
    stockCommand: results[1] || null,
    productId: id,
    storeId
  });
}

export async function updateProduct(context, productId, changes, {
  db, commandId, localMetadata
} = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const id = requiredText(productId, 'product_id');
  const current = await getLocalEntity({
    storeId, entityTable: 'products', entityId: id, includeDeleted: true
  }, { db });
  if (!current) throw new Error('product_not_found');
  if (current.deleted) throw new Error('product_already_archived');
  const merged={...current.payload,...(changes||{})};
  const hasCategoryId=Object.prototype.hasOwnProperty.call(changes||{},'category_id')||Object.prototype.hasOwnProperty.call(changes||{},'categoryId');
  const existingProducts = await listLocalEntities({ storeId, entityTable: 'products' }, { db });
  assertNoDuplicateProductIdentity(existingProducts, merged, id);
  const categoryId=hasCategoryId?(changes.category_id??changes.categoryId??null):
    (Object.prototype.hasOwnProperty.call(changes||{},'categoryName')||Object.prototype.hasOwnProperty.call(changes||{},'category')
      ? await ensureProductCategory(context,changes.categoryName??changes.category,{db})
      : current.payload.category_id??null);
  const fields = normalizeProductFields({ ...merged, category_id: categoryId });
  return saveLocalEntity(localProductMutation(
    context, id, fields, 'update', current.entityRevision,
    { commandId, localMetadata: localMetadata ?? {
      ...(current.localMetadata || {}),
      ...(Object.prototype.hasOwnProperty.call(changes || {},'categoryName') || Object.prototype.hasOwnProperty.call(changes || {},'category')
        ? { categoryName: changes.categoryName ?? changes.category ?? null } : {})
    } }
  ), { db });
}

export async function adjustProductStock(context, productId, input = {}, { db, commandId } = {}) {
  return createStockCommand(context, productId, input, { db, commandId });
}

export async function getProductStock(context, productId, { db } = {}) {
  const inventory = await getProductInventory(context, productId, { db });
  return inventory.quantity;
}

export async function upsertLegacyProduct(context, legacyProduct, { db } = {}) {
  const legacyId = requiredText(legacyProduct?.id, 'legacy_product_id');
  const storeId = requiredText(context?.storeId, 'context_store_id');
  let id = legacyProduct.cloudId || await getOrCreateLegacyUuid(storeId, 'products', legacyId, { db });
  let current = await getLocalEntity({
    storeId, entityTable: 'products', entityId: id, includeDeleted: true
  }, { db });
  if (!current && !legacyProduct.cloudId) {
    const localProducts = await listLocalEntities({ storeId, entityTable: 'products' }, { db });
    const identityMatch = findDuplicateProductIdentity(localProducts, legacyProduct);
    if (identityMatch) {
      id = identityMatch.product.entityId ?? identityMatch.product.payload?.id;
      current = await getLocalEntity({ storeId, entityTable: 'products', entityId: id, includeDeleted: true }, { db });
    }
  }
  const localMetadata = {
    legacyId: current?.localMetadata?.legacyId ?? (legacyProduct.legacyId ?? (legacyProduct.cloudId ? null : legacyId)),
    categoryName: optionalText(legacyProduct.category ?? legacyProduct.categoryName)
  };
  const categoryId=await ensureProductCategory(context,legacyProduct.category??legacyProduct.categoryName,{db});
  const fields = normalizeProductFields({ ...legacyProduct, category_id: categoryId });

  if (!current) {
    return createProduct(context, legacyProduct, {
      db, id,
      initialStock: legacyProduct.stock ?? 0,
      openingUnitCostToman: legacyProduct.buyPrice ?? legacyProduct.purchase_price_toman ?? 0,
      localMetadata
    });
  }
  if (current.deleted) throw new Error('legacy_product_already_archived');

  const inventory = await getProductInventory(context, id, { db });
  const targetStock = stockValue(legacyProduct.stock ?? inventory.quantity, 'legacy_stock');
  const delta = Math.round((targetStock - inventory.quantity) * 1000) / 1000;
  const currentFields = {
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
  };
  const fieldsChanged = JSON.stringify(fields) !== JSON.stringify(currentFields);
  if (!fieldsChanged && delta === 0) {
    return Object.freeze({ product: { entity: current, duplicate: true }, stockCommand: null, productId: id });
  }

  const createdAt = new Date().toISOString();
  const mutations = [];
  if (fieldsChanged) {
    mutations.push(localProductMutation(context, id, fields, 'update', current.entityRevision, {
      createdAt, localMetadata
    }));
  }
  if (delta > 0) {
    mutations.push(stockMutationInput(context, id, {
      action: 'adjustment_in',
      quantity: delta,
      unitCostToman: fields.purchase_price_toman,
      notes: 'اصلاح موجودی هنگام انتقال از نسخه محلی',
      commandId: createSyncUuid(),
      createdAt: new Date(Date.parse(createdAt) + 1).toISOString()
    }));
  } else if (delta < 0) {
    mutations.push(stockMutationInput(context, id, {
      action: 'adjustment_out',
      quantity: Math.abs(delta),
      unitCostToman: null,
      notes: 'اصلاح موجودی هنگام انتقال از نسخه محلی',
      commandId: createSyncUuid(),
      createdAt: new Date(Date.parse(createdAt) + 1).toISOString()
    }));
  }

  const results = await saveLocalEntityBatch(mutations, { db });
  return Object.freeze({
    product: results.find(result => result.command?.entityType === 'products') || { entity: current, duplicate: true },
    stockCommand: results.find(result => result.command?.entityType === 'stock_commands') || null,
    productId: id
  });
}

export async function archiveProduct(context, productId, { db, commandId } = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const id = requiredText(productId, 'product_id');
  const current = await getLocalEntity({
    storeId, entityTable: 'products', entityId: id, includeDeleted: true
  }, { db });
  if (!current) throw new Error('product_not_found');
  if (current.deleted) return Object.freeze({ entity: current, duplicate: true });
  return saveLocalEntity({
    context,
    entityTable: 'products',
    entityId: id,
    operation: 'delete',
    baseRevision: current.entityRevision,
    commandId,
    payload: productPayload(storeId, id, { ...current.payload, is_active: false }),
    localMetadata: current.localMetadata
  }, { db });
}

const STOCK_RECONCILIATION_ERRORS = new Set([
  'stock_projection_needs_reconciliation',
  'stock_projection_checkpoint_missing',
  'stock_projection_mixed_sequence_metadata',
  'stock_projection_sequence_invalid',
  'stock_projection_duplicate_sequence',
  'stock_projection_server_revision_invalid'
]);

export function isInventoryReconciliationError(error) {
  return STOCK_RECONCILIATION_ERRORS.has(String(error?.message || error || ''));
}

export async function listProducts(context, { db, includeInactive = false } = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const records = await listLocalEntities({ storeId, entityTable: 'products', includeDeleted: false }, { db });
  const active = records.filter(record => includeInactive || record.payload.is_active !== false);
  const categoryRows=await listProductCategories(context,{db});
  const categoryNames=new Map(categoryRows.map(category=>[String(category.id),category.name]));
  const products = await Promise.all(active.map(async record => {
    let inventory = null;
    let inventoryError = null;
    try {
      inventory = await getProductInventory(context, record.entityId, { db });
    } catch (error) {
      if (!isInventoryReconciliationError(error)) throw error;
      inventoryError = String(error.message || 'stock_reconciliation_required');
    }
    return Object.freeze({
      ...record.payload,
      stock: inventory ? inventory.quantity : null,
      inventoryValue: inventory ? inventory.inventoryValue : null,
      averageCost: inventory ? inventory.averageCost : null,
      inventoryStatus: inventory ? 'available' : 'reconciliation_required',
      inventoryError,
      legacyId: record.localMetadata?.legacyId ?? null,
      categoryName: record.payload.category_id ? (categoryNames.get(String(record.payload.category_id)) ?? null) : (record.localMetadata?.categoryName ?? null),
      entityRevision: record.entityRevision,
      syncState: record.syncState,
      pendingSync: record.pendingSync
    });
  }));
  return Object.freeze(products);
}

export async function findProduct(context, productId, { db } = {}) {
  const storeId = requiredText(context?.storeId, 'context_store_id');
  const record = await getLocalEntity({
    storeId, entityTable: 'products', entityId: requiredText(productId, 'product_id')
  }, { db });
  if (!record) return null;
  const inventory = await getProductInventory(context, productId, { db });
  const categoryRows=await listProductCategories(context,{db});
  const category=categoryRows.find(item=>String(item.id)===String(record.payload.category_id||''));
  return Object.freeze({
    ...record.payload,
    stock: inventory.quantity,
    inventoryValue: inventory.inventoryValue,
    averageCost: inventory.averageCost,
    legacyId: record.localMetadata?.legacyId ?? null,
    categoryName: record.payload.category_id ? (category?.name ?? null) : (record.localMetadata?.categoryName ?? null),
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
