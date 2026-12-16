import test from 'node:test';
import assert from 'node:assert/strict';
import api, { HesabManCore } from './core-bridge.js';

test('browser bridge exposes the same shared accounting core API', () => {
  assert.equal(api, HesabManCore);
  assert.equal(globalThis.HesabManCore, api);
  assert.equal(api.ACCOUNTING_CORE_VERSION, '0.1.0-staging');
});

test('bridge exposes required financial modules through one entry point', () => {
  for (const name of [
    'calculateInvoice',
    'calculatePaymentStatus',
    'calculateInventoryState',
    'calculateReturn',
    'calculateSupplierBalance',
    'calculateExpensePosition',
    'calculateStaffPosition',
    'calculateCashFlow',
    'calculateSalesProfit',
    'prepareLegacyInvoice',
    'prepareLegacyReturn',
    'calculateLegacyPaymentStatus',
    'createSyncCommand',
    'openSyncDatabase',
    'enqueueSyncCommand',
    'acknowledgeSyncCommand',
    'getOrCreateDeviceIdentity',
    'touchDeviceIdentity',
    'saveSyncCursor',
    'markSyncCommandFailed',
    'syncWithSupabase',
    'toSupabaseSyncChange',
    'applyRemoteChanges',
    'prepareRemoteChanges',
    'getLocalEntity',
    'listLocalEntities',
    'saveLocalEntity',
    'markLocalEntitySynced',
    'markLocalEntityConflict',
    'markLocalEntityFailed',
    'listLocalConflicts',
    'normalizeProductFields',
    'createProduct',
    'updateProduct',
    'archiveProduct',
    'listProducts',
    'findProduct',
    'searchProducts',
    'parseStockQuantity',
    'prepareStockCommand',
    'mapPendingStockCommand',
    'createStockCommand',
    'getProductInventory',
    'listInventory',
    'normalizeSupplier',
    'saveSupplier',
    'archiveSupplier',
    'listSuppliers',
    'normalizeStoreExpense',
    'saveStoreExpense',
    'archiveStoreExpense',
    'listStoreExpenses',
    'normalizeStaff',
    'saveStaff',
    'archiveStaff',
    'listStaff',
    'prepareIndependentPayment',
    'recordIndependentPayment',
    'prepareStaffTransaction',
    'recordStaffTransaction',
    'prepareStaffPersonalExpense',
    'recordStaffPersonalExpense'
  ]) {
    assert.equal(typeof api[name], 'function', name + '_must_be_exported');
  }
});

test('bridge API is immutable', () => {
  assert.equal(Object.isFrozen(api), true);
});
