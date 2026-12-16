import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSyncCommand,
  createDeviceIdentity,
  validateSyncCommand,
  canonicalizePayload,
  SYNC_DB_NAME,
  SYNC_DB_VERSION
} from './sync-queue.js';

const base = {
  commandId: '4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
  storeId: 'a2b3c4d5-1111-4222-8333-123456789abc',
  deviceId: 'b2b3c4d5-1111-4222-8333-123456789abc',
  actorId: 'c2b3c4d5-1111-4222-8333-123456789abc',
  entityType: 'invoice',
  entityId: 'd2b3c4d5-1111-4222-8333-123456789abc',
  operation: 'insert',
  baseRevision: 0,
  createdAt: '2026-12-16T00:00:00.000Z',
  schemaVersion: 1,
  payload: { total: 125_000, type: 'sale', items: [{ productId: 'P1', quantity: 2 }] }
};

test('creates a validated immutable pending sync command', () => {
  const command = createSyncCommand(base);
  assert.equal(command.status, 'pending');
  assert.equal(command.attempts, 0);
  assert.equal(command.commandId, base.commandId);
  assert.equal(Object.isFrozen(command), true);
  assert.equal(validateSyncCommand(command), true);
});

test('canonical payload serialization ignores object key insertion order', () => {
  assert.equal(
    canonicalizePayload({ b: 2, a: 1, nested: { z: true, x: false } }),
    canonicalizePayload({ nested: { x: false, z: true }, a: 1, b: 2 })
  );
});

test('rejects invalid operation, revision, schema and date', () => {
  assert.throws(() => createSyncCommand({ ...base, operation: 'cancel' }), /invalid_sync_operation/);
  assert.throws(() => createSyncCommand({ ...base, baseRevision: -1 }), /invalid_base_revision/);
  assert.throws(() => createSyncCommand({ ...base, schemaVersion: 0 }), /invalid_schema_version/);
  assert.throws(() => createSyncCommand({ ...base, createdAt: 'not-a-date' }), /invalid_command_created_at/);
});

test('rejects non-JSON, undefined, non-finite and circular payload values', () => {
  assert.throws(() => canonicalizePayload({ amount: Number.NaN }), /finite/);
  assert.throws(() => canonicalizePayload({ amount: undefined }), /undefined/);
  assert.throws(() => canonicalizePayload({ amount: 1n }), /json_compatible/);
  const circular = {};
  circular.self = circular;
  assert.throws(() => canonicalizePayload(circular), /circular/);
});

test('uses a separate versioned database name for the offline queue', () => {
  assert.equal(SYNC_DB_NAME, 'HesabManCoreStagingDB');
  assert.equal(SYNC_DB_VERSION, 4);
});


test('creates a stable device identity record without store or account data', () => {
  const identity = createDeviceIdentity({
    deviceId: 'e2b3c4d5-1111-4222-8333-123456789abc',
    createdAt: '2026-12-16T00:00:00.000Z'
  });
  assert.equal(identity.key, 'primary');
  assert.equal(identity.deviceId, 'e2b3c4d5-1111-4222-8333-123456789abc');
  assert.equal(identity.lastSeenAt, identity.createdAt);
  assert.equal(Object.isFrozen(identity), true);
});

test('rejects malformed device identity UUID', () => {
  assert.throws(() => createDeviceIdentity({ deviceId: 'device-1' }), /device_id_must_be_uuid/);
});


test('server-compatible queue operations are insert, update and delete only', () => {
  for (const operation of ['insert', 'update', 'delete']) {
    assert.equal(validateSyncCommand({ ...base, operation }), true);
  }
  assert.throws(() => createSyncCommand({ ...base, operation: 'cancel' }), /invalid_sync_operation/);
});
