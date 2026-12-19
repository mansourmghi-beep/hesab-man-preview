import { createStockBasis } from './stock-basis.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requiredText(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(field + '_required');
  return value.trim();
}

function requiredUuid(value, field) {
  const text = requiredText(value, field);
  if (!UUID.test(text)) throw new TypeError(field + '_invalid');
  return text.toLowerCase();
}

/**
 * Build the immutable client contract for a stock-affecting invoice post.
 * Persistence, sequence allocation and server acceptance are deliberately
 * separate: callers must allocate sequence + capture basis atomically before
 * they can enqueue this intent.
 */
export function prepareStockPostIntent({
  context,
  invoiceId,
  commandId,
  sequence,
  stockBasis,
  createdAt = new Date().toISOString()
} = {}) {
  const storeId = requiredUuid(context?.storeId, 'context_store_id');
  const deviceId = requiredUuid(context?.deviceId, 'context_device_id');
  const actorId = requiredUuid(context?.userId, 'context_user_id');
  const stableInvoiceId = requiredUuid(invoiceId, 'invoice_id');
  const stableCommandId = requiredUuid(commandId, 'stock_post_command_id');
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new RangeError('stock_post_sequence_invalid');
  }
  const timestamp = new Date(createdAt);
  if (!Number.isFinite(timestamp.getTime())) throw new TypeError('stock_post_created_at_invalid');
  const basis = createStockBasis(stockBasis);
  return Object.freeze({
    commandId: stableCommandId,
    storeId,
    deviceId,
    actorId,
    entityType: 'stock_post_intents',
    entityId: stableCommandId,
    operation: 'insert',
    baseRevision: 0,
    createdAt: timestamp.toISOString(),
    schemaVersion: 1,
    payload: Object.freeze({
      id: stableCommandId,
      store_id: storeId,
      device_id: deviceId,
      invoice_id: stableInvoiceId,
      device_sequence: sequence,
      stock_basis: basis
    })
  });
}
