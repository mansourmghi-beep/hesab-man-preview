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

const api = Object.freeze({ ...AccountingCore, ...SyncQueue, ...SupabaseSync, ...OfflineRepository, ...ProductService, ...StockService, ...OperationsService, prepareLegacyInvoice, prepareLegacyReturn, calculateLegacyPaymentStatus });
globalThis.HesabManCore = api;

if (typeof document !== 'undefined') {
  document.dispatchEvent(new CustomEvent('hesabman:core-ready', {
    detail: Object.freeze({ version: api.ACCOUNTING_CORE_VERSION })
  }));
}

export { api as HesabManCore };
export default api;
