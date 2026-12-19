/**
 * Offline-first stock commands and local inventory projection.
 * Posted invoice stock movements are created by the server invoice RPCs;
 * this service only handles opening stock and manual adjustments.
 */
import { calculateInventoryState } from '../../packages/accounting-core/inventory.js';
import { parseToman, normalizeDigits } from '../../packages/accounting-core/money.js';
import { createSyncUuid } from './sync-queue.js';
import { listLocalEntities, saveLocalEntity } from './offline-repository.js';
import { findProduct, listProducts } from './product-service.js';

const INCOMING = new Set(['opening', 'adjustment_in']);
const OUTGOING = new Set(['adjustment_out']);

export function parseStockQuantity(value) {
  let text = normalizeDigits(value).trim().replace(/٫/g, '.');
  if (!/^\d+(?:\.\d{1,3})?$/.test(text)) throw new TypeError('invalid_stock_quantity');
  const quantity = Number(text);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 999999999999) {
    throw new RangeError('stock_quantity_out_of_range');
  }
  return quantity;
}

export function prepareStockCommand({ context, productId, action, quantity, unitCostToman, notes, commandId = createSyncUuid() } = {}) {
  const storeId = String(context?.storeId || '').trim();
  const id = String(productId || '').trim();
  if (!storeId) throw new TypeError('context_store_id_required');
  if (!id) throw new TypeError('product_id_required');
  if (![...INCOMING, ...OUTGOING].includes(action)) throw new TypeError('invalid_stock_action');
  const qty = parseStockQuantity(quantity);
  const reason = String(notes ?? '').trim();
  if (action !== 'opening' && !reason) throw new TypeError('adjustment_reason_required');
  if (reason.length > 1000) throw new RangeError('adjustment_reason_too_long');

  let cost = null;
  if (INCOMING.has(action)) {
    if (unitCostToman === undefined || unitCostToman === null) throw new TypeError('stock_unit_cost_required');
    cost = parseToman(unitCostToman);
    if (cost < 0) throw new RangeError('stock_unit_cost_must_not_be_negative');
  } else if (unitCostToman !== undefined && unitCostToman !== null) {
    throw new TypeError('adjustment_out_cost_is_calculated');
  }

  return Object.freeze({
    commandId,
    entityId: commandId,
    entityTable: 'stock_commands',
    operation: 'insert',
    baseRevision: 0,
    payload: Object.freeze({
      id: commandId,
      store_id: storeId,
      action,
      product_id: id,
      quantity: qty,
      unit_cost_toman: cost,
      notes: reason || null
    })
  });
}

export async function createStockCommand(context, productId, input, { db, commandId } = {}) {
  const product = await findProduct(context, productId, { db });
  if (!product) throw new Error('product_not_found');
  if (product.pendingSync) throw new Error('product_must_sync_before_stock_adjustment');
  if (!product.is_active) throw new Error('inactive_product_stock_adjustment_blocked');

  const command = prepareStockCommand({
    context,
    productId,
    ...input,
    commandId: commandId || input?.commandId || createSyncUuid()
  });

  if (command.payload.action === 'opening') {
    const existing = await listLocalEntities({
      storeId: context.storeId,
      entityTable: 'stock_movements'
    }, { db });
    if (existing.some(record => record.payload.product_id === productId)) {
      throw new Error('opening_stock_already_recorded');
    }
  }

  return saveLocalEntity({
    context,
    entityTable: command.entityTable,
    entityId: command.entityId,
    operation: command.operation,
    baseRevision: command.baseRevision,
    commandId: command.commandId,
    payload: command.payload
  }, { db });
}

export function mapPendingStockCommand(record) {
  if (!record?.pendingSync || !['pending', 'sending'].includes(record.syncState)) return null;
  const payload = record.payload || {};
  const action = payload.action;
  if (!['opening', 'adjustment_in', 'adjustment_out'].includes(action)) {
    throw new TypeError('invalid_pending_stock_command_action');
  }
  const movement = {
    type: action,
    quantity: parseStockQuantity(payload.quantity)
  };
  if (INCOMING.has(action)) {
    if (payload.unit_cost_toman === null || payload.unit_cost_toman === undefined) {
      throw new TypeError('pending_stock_command_cost_missing');
    }
    movement.costAmount = Math.round(movement.quantity * parseToman(payload.unit_cost_toman));
  }
  return Object.freeze(movement);
}

function movementForInventory(record) {
  const row = record.payload;
  const rawType = row.movement_type;
  const delta = Number(row.quantity_delta);
  const type = rawType === 'reversal'
    ? (delta > 0 ? 'sale_return' : 'purchase_return')
    : rawType;
  const quantity = Math.abs(delta);
  const unitCost = row.unit_cost_toman === null || row.unit_cost_toman === undefined
    ? null
    : parseToman(row.unit_cost_toman);
  const exactCost = row.cost_amount_toman === null || row.cost_amount_toman === undefined
    ? null
    : parseToman(row.cost_amount_toman);
  const movement = { type, quantity };
  if (exactCost !== null) {
    movement.costAmount = exactCost;
  } else if (INCOMING.has(type) || type === 'purchase' || type === 'sale_return' || type === 'purchase_return') {
    if (unitCost === null) throw new Error('stock_movement_cost_history_missing');
    movement.costAmount = Math.round(quantity * unitCost);
  }
  return movement;
}

/**
 * Order local stock projection entries by their durable device sequence.
 * Legacy entries with no sequence may use timestamps only when the entire
 * pending projection is legacy; mixing sequenced and unsequenced operations
 * is ambiguous and must not silently produce a potentially wrong balance.
 */
export function orderProvisionalStockOperations(entries) {
  if (!Array.isArray(entries)) throw new TypeError('stock_projection_entries_required');
  const sequenced = entries.filter(entry => entry.sequence !== null && entry.sequence !== undefined);
  if (sequenced.length && sequenced.length !== entries.length) {
    throw new Error('stock_projection_mixed_sequence_metadata');
  }
  if (sequenced.length) {
    const seen = new Set();
    for (const entry of sequenced) {
      if (!Number.isSafeInteger(entry.sequence) || entry.sequence < 1) {
        throw new Error('stock_projection_sequence_invalid');
      }
      if (seen.has(entry.sequence)) throw new Error('stock_projection_duplicate_sequence');
      seen.add(entry.sequence);
    }
    return [...entries].sort((a, b) => a.sequence - b.sequence);
  }
  return [...entries].sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
}

/**
 * A provisional operation is safe to project only against the server stock
 * checkpoint it actually observed when it was created. Newer, unexplained
 * server movements may belong to another device and make valuation ambiguous.
 */
export function orderStockProjectionAgainstServer(serverRecords, provisionalEntries) {
  if (!Array.isArray(serverRecords) || !Array.isArray(provisionalEntries)) {
    throw new TypeError('stock_projection_snapshot_required');
  }
  for (const entry of provisionalEntries) {
    const base = entry.baseStockRevision;
    if (!Number.isSafeInteger(base) || base < 0) {
      throw new Error('stock_projection_checkpoint_missing');
    }
    const newer = serverRecords.some(record => {
      const revision = Number(record.serverRevision || 0);
      if (!Number.isSafeInteger(revision) || revision < 0) {
        throw new Error('stock_projection_server_revision_invalid');
      }
      return revision > base;
    });
    if (newer) throw new Error('stock_projection_needs_reconciliation');
  }
  return orderProvisionalStockOperations(provisionalEntries);
}

export async function getProductInventory(context, productId, { db } = {}) {
  const storeId = String(context?.storeId || '').trim();
  const id = String(productId || '').trim();
  if (!storeId || !id) throw new TypeError('store_and_product_required');
  const records = await listLocalEntities({ storeId, entityTable: 'stock_movements' }, { db });
  const movements = records
    .filter(record => record.payload.product_id === id)
    .sort((a, b) => a.serverRevision - b.serverRevision)
    .map(movementForInventory);
  const pendingCommands = await listLocalEntities({ storeId, entityTable: 'stock_commands' }, { db });
  const provisional = pendingCommands
    .filter(record => record.payload.product_id === id && !records.some(movement =>
      String(movement.payload?.idempotency_key || '').toLowerCase() === String(record.entityId).toLowerCase()
    ))
    .map(record => {
      const basisProduct = record.localMetadata?.stockBasis?.products?.find(entry => entry.product_id === id);
      return {
        at: record.localUpdatedAt || '',
        sequence: record.localMetadata?.stockSequence ?? null,
        baseStockRevision: basisProduct?.base_stock_revision ?? record.localMetadata?.stockBasis?.base_stock_revision,
        movement: mapPendingStockCommand(record)
      };
    })
    .filter(item => item.movement);

  // Locally posted invoices affect stock immediately, before the server
  // posts them. Once a matching server movement arrives, its local projection
  // is skipped to avoid counting the same invoice twice.
  const serverInvoiceIds = new Set(records
    .filter(record => record.payload.product_id === id && (
      (record.payload.source_type === 'invoice' && record.payload.source_id) || record.payload.invoice_id
    ))
    .map(record => String(
      record.payload.source_type === 'invoice' && record.payload.source_id
        ? record.payload.source_id
        : record.payload.invoice_id
    )));
  const [invoiceRows, itemRows] = await Promise.all([
    listLocalEntities({ storeId, entityTable: 'invoices' }, { db }),
    listLocalEntities({ storeId, entityTable: 'invoice_items' }, { db })
  ]);
  const localInvoices = invoiceRows
    .filter(record => record.localMetadata?.locallyPosted && !serverInvoiceIds.has(String(record.entityId)))
    .sort((a, b) => String(a.localMetadata?.localPostedAt || '').localeCompare(String(b.localMetadata?.localPostedAt || '')));
  const invoiceType = {
    sale: 'sale',
    purchase: 'purchase',
    sale_return: 'sale_return',
    purchase_return: 'purchase_return'
  };
  for (const invoice of localInvoices) {
    const type = invoiceType[invoice.payload.invoice_kind];
    if (!type) continue;
    const invoiceItemsForProduct = itemRows.filter(row =>
      row.payload.invoice_id === invoice.entityId && row.payload.product_id === id
    );
    if (!invoiceItemsForProduct.length) continue;
    let invoiceQuantity = 0;
    let invoiceCostAmount = 0;
    for (const row of invoiceItemsForProduct) {
      const item = row.payload;
      const costAmount = Number(item.cost_amount_toman);
      if (!Number.isSafeInteger(costAmount) || costAmount < 0) {
        throw new Error('local_invoice_stock_cost_snapshot_missing');
      }
      invoiceQuantity += parseStockQuantity(item.quantity);
      invoiceCostAmount += costAmount;
      if (!Number.isSafeInteger(invoiceCostAmount)) throw new Error('local_invoice_stock_cost_snapshot_invalid');
    }
    const basisProduct = invoice.localMetadata?.stockBasis?.products?.find(entry => entry.product_id === id);
    provisional.push({
      at: invoice.localMetadata.localPostedAt || invoice.localUpdatedAt || '',
      sequence: invoice.localMetadata.stockSequence ?? null,
      baseStockRevision: basisProduct?.base_stock_revision,
      movement: { type, quantity: invoiceQuantity, costAmount: invoiceCostAmount }
    });
  }
  const orderedProvisional = orderStockProjectionAgainstServer(records.filter(record =>
    record.payload.product_id === id
  ), provisional);
  return calculateInventoryState({ movements: [...movements, ...orderedProvisional.map(item => item.movement)] });
}

export async function listInventory(context, { db } = {}) {
  const products = await listProducts(context, { db });
  const inventory = [];
  for (const product of products) {
    const state = await getProductInventory(context, product.id, { db });
    inventory.push(Object.freeze({ ...product, ...state }));
  }
  return Object.freeze(inventory);
}
