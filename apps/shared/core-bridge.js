/**
 * Browser bridge for the shared accounting core.
 *
 * The business modules remain pure ES modules. This thin adapter exposes
 * the same immutable API to the existing mobile page's classic inline
 * handlers and to the independent desktop UI.
 */
import * as AccountingCore from '../../packages/accounting-core/index.js';
import { prepareLegacyInvoice, calculateLegacyPaymentStatus } from './legacy-adapter.js';
import { prepareLegacyReturn } from './legacy-return-adapter.js';
import * as SyncQueue from './sync-queue.js';
import * as SupabaseSync from './supabase-sync.js';
import * as OfflineRepository from './offline-repository.js';
import * as ProductService from './product-service.js';
import * as StockService from './stock-service.js';
import * as OperationsService from './operations-service.js';
import * as ReportsService from './reports-service.js';
import * as InvoiceService from './invoice-service.js';
import * as ChecksService from './checks-service.js';
import * as PaymentReversalService from './payment-reversal-service.js';
import * as BackupService from './backup-service.js';
import * as BarcodeScanner from './barcode-scanner.js';
import * as PrintLayout from './print-layout.js';
import * as PrintBridgeService from './print-bridge-service.js';
import * as LegacyInvoiceMirror from './legacy-invoice-mirror.js';
import { getSupabaseClient } from './supabase-client.js';

async function syncNow(context = globalThis.HesabManContext, options = {}) {
  const supabase = options.supabase || await getSupabaseClient();
  return SupabaseSync.syncWithSupabase({
    supabase,
    context,
    applyRemoteChanges: OfflineRepository.applyRemoteChanges,
    db: options.db,
    queue: options.queue,
    batchSize: options.batchSize,
    maxPullPages: options.maxPullPages,
    pageSize: options.pageSize,
    processInbox: options.processInbox
  });
}

const api = Object.freeze({
  ...AccountingCore,
  ...SyncQueue,
  ...SupabaseSync,
  ...OfflineRepository,
  ...ProductService,
  ...StockService,
  ...OperationsService,
  ...ReportsService,
  ...InvoiceService,
  ...ChecksService,
  ...PaymentReversalService,
  ...BackupService,
  ...BarcodeScanner,
  ...PrintLayout,
  ...PrintBridgeService,
  ...LegacyInvoiceMirror,
  getSupabaseClient,
  syncNow,
  prepareLegacyInvoice,
  prepareLegacyReturn,
  calculateLegacyPaymentStatus
});
globalThis.HesabManCore = api;

if (typeof document !== 'undefined') {
  document.dispatchEvent(new CustomEvent('hesabman:core-ready', {
    detail: Object.freeze({ version: api.ACCOUNTING_CORE_VERSION })
  }));
}

export { api as HesabManCore };
export default api;
