import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStockQuantity, prepareStockCommand, mapPendingStockCommand, orderProvisionalStockOperations, orderStockProjectionAgainstServer } from './stock-service.js';

const context = { storeId: 'a2b3c4d5-1111-4222-8333-123456789abc' };
const productId = 'd2b3c4d5-1111-4222-8333-123456789abc';
const commandId = '4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';

test('parses Persian decimal stock quantities up to three places', () => {
  assert.equal(parseStockQuantity('۱۲٫۵'), 12.5);
  assert.equal(parseStockQuantity('۰٫۱۲۵'), 0.125);
  assert.throws(() => parseStockQuantity('1.2345'), /invalid_stock_quantity/);
  assert.throws(() => parseStockQuantity('0'), /out_of_range/);
});

test('prepares an opening stock command with required acquisition cost', () => {
  const command = prepareStockCommand({
    context, productId, action: 'opening',
    quantity: '۱۰', unitCostToman: '۱٬۲۰۰',
    commandId
  });
  assert.equal(command.entityId, commandId);
  assert.equal(command.payload.id, commandId);
  assert.equal(command.payload.store_id, context.storeId);
  assert.equal(command.payload.action, 'opening');
  assert.equal(command.payload.quantity, 10);
  assert.equal(command.payload.unit_cost_toman, 1_200);
  assert.equal(command.payload.notes, null);
});

test('manual stock adjustments require a reason and incoming cost', () => {
  assert.throws(() => prepareStockCommand({
    context, productId, action: 'adjustment_in', quantity: 2, unitCostToman: 500
  }), /adjustment_reason_required/);
  assert.throws(() => prepareStockCommand({
    context, productId, action: 'adjustment_in', quantity: 2, notes: 'اصلاح موجودی'
  }), /stock_unit_cost_required/);
  assert.throws(() => prepareStockCommand({
    context, productId, action: 'adjustment_out', quantity: 1
  }), /adjustment_reason_required/);
});

test('outgoing adjustment cost is calculated from weighted average, not entered', () => {
  const command = prepareStockCommand({
    context, productId, action: 'adjustment_out',
    quantity: 1.5, notes: 'کسری شمارش',
    commandId
  });
  assert.equal(command.payload.unit_cost_toman, null);
  assert.equal(command.payload.notes, 'کسری شمارش');
  assert.throws(() => prepareStockCommand({
    context, productId, action: 'adjustment_out',
    quantity: 1, unitCostToman: 100, notes: 'کسری'
  }), /adjustment_out_cost_is_calculated/);
});

test('rejects unsupported action, invalid cost and excessive notes', () => {
  assert.throws(() => prepareStockCommand({
    context, productId, action: 'sale', quantity: 1, commandId
  }), /invalid_stock_action/);
  assert.throws(() => prepareStockCommand({
    context, productId, action: 'opening', quantity: 1, unitCostToman: -1, commandId
  }), /negative/);
  assert.throws(() => prepareStockCommand({
    context, productId, action: 'adjustment_in', quantity: 1,
    unitCostToman: 10, notes: 'x'.repeat(1001), commandId
  }), /too_long/);
});


test('includes pending offline stock commands in provisional inventory', () => {
  const opening = mapPendingStockCommand({
    pendingSync: true,
    syncState: 'pending',
    payload: { action: 'opening', quantity: 3, unit_cost_toman: 1_500 }
  });
  assert.deepEqual(opening, { type: 'opening', quantity: 3, costAmount: 4_500 });

  const outgoing = mapPendingStockCommand({
    pendingSync: true,
    syncState: 'pending',
    payload: { action: 'adjustment_out', quantity: 1 }
  });
  assert.deepEqual(outgoing, { type: 'adjustment_out', quantity: 1 });

  assert.equal(mapPendingStockCommand({
    pendingSync: false,
    syncState: 'synced',
    payload: { action: 'opening', quantity: 3, unit_cost_toman: 1_500 }
  }), null);
});


test('orders local provisional stock movements by durable sequence, not wall-clock time', () => {
  const entries = [
    { sequence: 2, at: '2026-12-18T09:00:00.000Z', movement: { type: 'sale', quantity: 1 } },
    { sequence: 1, at: '2026-12-18T10:00:00.000Z', movement: { type: 'purchase', quantity: 3 } }
  ];
  assert.deepEqual(orderProvisionalStockOperations(entries).map(row => row.sequence), [1, 2]);
});

test('fails closed when local stock projection mixes sequenced and legacy operations', () => {
  assert.throws(() => orderProvisionalStockOperations([
    { sequence: 1, at: '2026-12-18T09:00:00.000Z' },
    { sequence: null, at: '2026-12-18T09:01:00.000Z' }
  ]), /mixed_sequence_metadata/);
});

test('rejects duplicate or invalid local stock sequences', () => {
  assert.throws(() => orderProvisionalStockOperations([
    { sequence: 1 }, { sequence: 1 }
  ]), /duplicate_sequence/);
  assert.throws(() => orderProvisionalStockOperations([
    { sequence: 0 }
  ]), /sequence_invalid/);
});


test('accepts server movements at or below each provisional operation checkpoint', () => {
  const ordered = orderStockProjectionAgainstServer(
    [{ serverRevision: 4 }, { serverRevision: 7 }],
    [{ sequence: 2, baseStockRevision: 7 }, { sequence: 1, baseStockRevision: 7 }]
  );
  assert.deepEqual(ordered.map(row => row.sequence), [1, 2]);
});

test('fails closed when a newer server movement arrived after a local checkpoint', () => {
  assert.throws(() => orderStockProjectionAgainstServer(
    [{ serverRevision: 8 }],
    [{ sequence: 1, baseStockRevision: 7 }]
  ), /needs_reconciliation/);
});

test('fails closed when a provisional operation has no trustworthy server checkpoint', () => {
  assert.throws(() => orderStockProjectionAgainstServer(
    [{ serverRevision: 2 }],
    [{ sequence: 1, baseStockRevision: undefined }]
  ), /checkpoint_missing/);
});

test('validates server revisions before using them as stock checkpoints', () => {
  assert.throws(() => orderStockProjectionAgainstServer(
    [{ serverRevision: -1 }],
    [{ sequence: 1, baseStockRevision: 1 }]
  ), /server_revision_invalid/);
});
