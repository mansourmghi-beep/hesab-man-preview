import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKUP_FORMAT, createBackupEnvelope, validateBackupEnvelope,
  buildBackupMergePlan, parseBackupText
} from './backup-service.js';

const storeId = 'a2b3c4d5-1111-4222-8333-123456789abc';
const deviceA = 'b2b3c4d5-1111-4222-8333-123456789abc';
const deviceB = 'c2b3c4d5-1111-4222-8333-123456789abc';

function backup(stores) {
  return createBackupEnvelope({
    storeId, deviceId: deviceA, databaseVersion: 7,
    createdAt: '2026-12-17T00:00:00.000Z', stores
  });
}

test('creates and parses a versioned backup tied to the same store', () => {
  const value = backup({
    invoices: { keyPath: 'id', records: [{ id: 'inv-1', total: 250000 }] },
    sync_commands: { keyPath: 'commandId', records: [{ commandId: 'cmd-1', status: 'pending' }] }
  });
  assert.equal(value.format, BACKUP_FORMAT);
  assert.equal(parseBackupText(JSON.stringify(value), { expectedStoreId: storeId }).sourceDeviceId, deviceA);
  assert.throws(() => validateBackupEnvelope(value, { expectedStoreId: 'another-store' }), /backup_store_mismatch/);
});

test('rejects malformed, unsupported and future backup versions', () => {
  assert.throws(() => parseBackupText('not json'), /backup_json_invalid/);
  assert.throws(() => parseBackupText(''), /backup_file_empty/);
  const value = backup({ invoices: { keyPath: 'id', records: [] } });
  assert.throws(() => validateBackupEnvelope({ ...value, formatVersion: 99 }), /backup_format_version_unsupported/);
  assert.throws(() => validateBackupEnvelope({ ...value, databaseVersion: 99 }), /backup_database_version_unsupported/);
});

test('merge adds missing rows but never replaces an existing accounting record', () => {
  const value = backup({
    invoices: { keyPath: 'id', records: [
      { id: 'inv-1', total: 250000 },
      { id: 'inv-2', total: 120000 }
    ] }
  });
  const plan = buildBackupMergePlan(value, {
    invoices: { keyPath: 'id', records: [{ id: 'inv-1', total: 250000 }] }
  });
  assert.equal(plan.additions, 1);
  assert.deepEqual(plan.conflicts, []);
  assert.equal(plan.writes[0].record.id, 'inv-2');
  assert.equal(plan.writes[0].operation, 'add');
});

test('different values at the same key are reported as conflicts, not overwritten', () => {
  const value = backup({
    invoices: { keyPath: 'id', records: [{ id: 'inv-1', total: 250000 }] }
  });
  const plan = buildBackupMergePlan(value, {
    invoices: { keyPath: 'id', records: [{ id: 'inv-1', total: 300000 }] }
  });
  assert.equal(plan.writes.length, 0);
  assert.deepEqual(plan.conflicts, [{
    storeName: 'invoices', key: 'inv-1', reason: 'existing_record_differs'
  }]);
});

test('keeps target device identity local and never imports source device settings', () => {
  const value = backup({
    device_settings: { keyPath: 'key', records: [
      { key: 'primary', deviceId: deviceA },
      { key: 'migration:legacy', completed: true }
    ] }
  });
  const plan = buildBackupMergePlan(value, {
    device_settings: { keyPath: 'key', records: [{ key: 'primary', deviceId: deviceB }] }
  });
  assert.equal(plan.writes.length, 0);
  assert.equal(plan.skippedDeviceMetadata, 2);
});

test('same-device backup restores stock sequence checkpoint without rolling it back', () => {
  const key = 'stock-sequence:' + storeId + ':' + deviceA;
  const value = backup({
    device_settings: { keyPath: 'key', records: [
      { key: 'primary', deviceId: deviceA },
      { key, value: 12, updatedAt: '2026-12-18T00:00:00.000Z' }
    ] }
  });
  const plan = buildBackupMergePlan(value, {
    device_settings: { keyPath: 'key', records: [
      { key: 'primary', deviceId: deviceA },
      { key, value: 8 }
    ] }
  }, { targetDeviceId: deviceA });
  assert.equal(plan.writes.length, 1);
  assert.equal(plan.writes[0].storeName, 'device_settings');
  assert.equal(plan.writes[0].operation, 'put');
  assert.equal(plan.writes[0].record.value, 12);
  assert.equal(plan.skippedDeviceMetadata, 1);

  const newer = buildBackupMergePlan(value, {
    device_settings: { keyPath: 'key', records: [
      { key: 'primary', deviceId: deviceA },
      { key, value: 20 }
    ] }
  }, { targetDeviceId: deviceA });
  assert.equal(newer.writes.length, 0);
});

test('cross-device backup never imports stock sequence checkpoints', () => {
  const key = 'stock-sequence:' + storeId + ':' + deviceA;
  const value = backup({
    device_settings: { keyPath: 'key', records: [
      { key: 'primary', deviceId: deviceA },
      { key, value: 12 }
    ] }
  });
  const plan = buildBackupMergePlan(value, {
    device_settings: { keyPath: 'key', records: [
      { key: 'primary', deviceId: deviceB }
    ] }
  }, { targetDeviceId: deviceB });
  assert.equal(plan.writes.length, 0);
  assert.equal(plan.skippedDeviceMetadata, 2);
});

test('same-device sync cursor restore only moves forward', () => {
  const value = backup({
    sync_cursors: { keyPath: 'storeId', records: [{ storeId, cursor: 15 }] }
  });
  const plan = buildBackupMergePlan(value, {
    sync_cursors: { keyPath: 'storeId', records: [{ storeId, cursor: 10 }] }
  }, { targetDeviceId: deviceA });
  assert.equal(plan.sameDevice, true);
  assert.equal(plan.cursorUpdates, 1);
  assert.equal(plan.writes[0].operation, 'put');
  assert.equal(plan.writes[0].record.cursor, 15);

  const newerTarget = buildBackupMergePlan(value, {
    sync_cursors: { keyPath: 'storeId', records: [{ storeId, cursor: 20 }] }
  }, { targetDeviceId: deviceA });
  assert.equal(newerTarget.cursorUpdates, 0);
  assert.equal(newerTarget.writes.length, 0);
});

test('cross-device restore never imports the source device pull cursor', () => {
  const value = backup({
    sync_cursors: { keyPath: 'storeId', records: [{ storeId, cursor: 150 }] }
  });
  const plan = buildBackupMergePlan(value, {
    sync_cursors: { keyPath: 'storeId', records: [{ storeId, cursor: 10 }] }
  }, { targetDeviceId: deviceB });
  assert.equal(plan.sameDevice, false);
  assert.equal(plan.cursorUpdates, 0);
  assert.equal(plan.skippedDeviceLocalState, 1);
  assert.equal(plan.writes.length, 0);
});

test('rejects unknown stores and key-path mismatches rather than dropping records', () => {
  const value = backup({ invoices: { keyPath: 'id', records: [] } });
  assert.throws(() => buildBackupMergePlan(value, {}), /backup_contains_unknown_store/);
  assert.throws(() => buildBackupMergePlan(value, {
    invoices: { keyPath: 'invoiceId', records: [] }
  }), /backup_key_path_mismatch/);
});

test('rejects non-JSON values and malformed backup records', () => {
  assert.throws(() => backup({
    invoices: { keyPath: 'id', records: [{ id: 'inv-1', amount: Number.NaN }] }
  }), /backup_non_finite_number/);
  assert.throws(() => backup({
    invoices: { keyPath: 'id', records: [{ amount: 1 }] }
  }), /backup_record_key_missing/);
});

test('imports the previous mobile JSON backup shape through a safe merge envelope', () => {
  const legacy = {
    version: 1,
    exportedAt: '2026-11-25T10:00:00.000Z',
    products: [{ id: 1, name: 'کالای قدیمی' }],
    parties: [], invoices: [], checks: [], staffNotes: [],
    staffPersonalExpenses: [], storeExpenses: [], paymentDocuments: []
  };
  const parsed = parseBackupText(JSON.stringify(legacy), { expectedStoreId: storeId });
  assert.equal(parsed.storeId, storeId);
  assert.equal(parsed.sourceDeviceId, 'legacy-mobile-json-backup');
  assert.equal(parsed.stores.products.records[0].name, 'کالای قدیمی');
});


test('blocks cross-device restore when main sync commands are still pending', () => {
  const value = backup({
    invoices: { keyPath: 'id', records: [{ id: 'invoice-1', total: 250000 }] },
    sync_commands: { keyPath: 'commandId', records: [{
      commandId: 'sync-cmd', storeId, deviceId: deviceA, actorId: 'user-a',
      entityType: 'products', entityId: 'product-a', operation: 'insert',
      baseRevision: 0, createdAt: '2026-12-17T00:00:00.000Z',
      schemaVersion: 1, payload: { id: 'product-a', store_id: storeId },
      status: 'pending', attempts: 0
    }] }
  });
  assert.throws(() => buildBackupMergePlan(value, {
    invoices: { keyPath: 'id', records: [] },
    sync_commands: { keyPath: 'commandId', records: [] }
  }, { targetDeviceId: deviceB }), /backup_pending_sync_commands_require_source_device/);
});

test('replays globally idempotent check and payment reversal queues on the receiving device', () => {
  const base = {
    storeId, deviceId: deviceA, actorId: 'user-a',
    createdAt: '2026-12-17T00:00:00.000Z', status: 'sending', attempts: 1
  };
  const stores = {
    check_transition_commands: { keyPath: 'commandId', records: [{
      ...base, commandId: 'check-cmd', checkId: 'check-a', newStatus: 'cleared'
    }] },
    payment_reversal_commands: { keyPath: 'commandId', records: [{
      ...base, commandId: 'reversal-cmd', paymentId: 'payment-a', reason: 'test'
    }] }
  };
  const value = backup(stores);
  const target = Object.fromEntries(Object.entries(stores).map(([name, source]) => [
    name, { keyPath: source.keyPath, records: [] }
  ]));
  const plan = buildBackupMergePlan(value, target, { targetDeviceId: deviceB });
  assert.equal(plan.additions, 2);
  for (const write of plan.writes) {
    assert.equal(write.record.deviceId, deviceB, write.storeName + ' must sync as target device');
    assert.equal(write.record.originDeviceId, deviceA, write.storeName + ' must retain origin');
    assert.equal(write.record.status, 'pending', write.storeName + ' must safely retry idempotently');
  }
});


test('same-device restore retains its pending sync outbox and can restore its cursor', () => {
  const value = backup({
    sync_commands: { keyPath: 'commandId', records: [{
      commandId: 'same-device-command', storeId, deviceId: deviceA, actorId: 'user-a',
      entityType: 'products', entityId: 'product-a', operation: 'insert',
      baseRevision: 0, createdAt: '2026-12-17T00:00:00.000Z',
      schemaVersion: 1, payload: { id: 'product-a', store_id: storeId },
      status: 'pending', attempts: 0
    }] },
    sync_cursors: { keyPath: 'storeId', records: [{ storeId, cursor: 15 }] }
  });
  const plan = buildBackupMergePlan(value, {
    sync_commands: { keyPath: 'commandId', records: [] },
    sync_cursors: { keyPath: 'storeId', records: [{ storeId, cursor: 10 }] }
  }, { targetDeviceId: deviceA });
  assert.equal(plan.sameDevice, true);
  assert.equal(plan.additions, 1);
  assert.equal(plan.cursorUpdates, 1);
  assert.equal(plan.writes.find(item => item.storeName === 'sync_commands').record.deviceId, deviceA);
});
