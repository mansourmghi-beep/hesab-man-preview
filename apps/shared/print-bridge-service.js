/**
 * Offline-first phone-to-Windows print queue.
 * A local outbox is authoritative until the server confirms the same job UUID.
 * The Windows device polls only its own queued jobs and claims them atomically.
 */
import {
  openSyncDatabase,
  createSyncUuid
} from './sync-queue.js';

const STORE = 'print_job_outbox';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function requiredUuid(value, field) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) fail(field + '_must_be_uuid');
  return value;
}

function safeJson(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('print_payload_number_invalid');
    return value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) fail('print_payload_circular');
    seen.add(value);
    const result = value.map(item => safeJson(item, seen));
    seen.delete(value);
    return result;
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    if (seen.has(value)) fail('print_payload_circular');
    seen.add(value);
    const result = {};
    for (const key of Object.keys(value)) {
      if (value[key] === undefined) fail('print_payload_undefined');
      result[key] = safeJson(value[key], seen);
    }
    seen.delete(value);
    return result;
  }
  fail('print_payload_must_be_json');
}

export function validatePrintJobInput(input = {}) {
  const jobId = requiredUuid(input.jobId || createSyncUuid(), 'job_id');
  const storeId = requiredUuid(input.storeId, 'store_id');
  const invoiceId = requiredUuid(input.invoiceId, 'invoice_id');
  const sourceDeviceId = requiredUuid(input.sourceDeviceId, 'source_device_id');
  const targetDeviceId = requiredUuid(input.targetDeviceId, 'target_device_id');
  if (sourceDeviceId === targetDeviceId) fail('print_source_and_target_must_differ');
  const paperWidthMm = Number(input.paperWidthMm || 58);
  if (![58, 80, 210].includes(paperWidthMm)) fail('print_paper_width_invalid');
  const payload = safeJson(input.payload);
  if (!payload || Array.isArray(payload) || typeof payload !== 'object') fail('print_payload_object_required');
  if (new TextEncoder().encode(JSON.stringify(payload)).length > 262144) fail('print_payload_too_large');
  return {
    jobId, storeId, invoiceId, sourceDeviceId, targetDeviceId,
    paperWidthMm, payload
  };
}

function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('indexeddb_request_failed'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('indexeddb_transaction_aborted'));
    tx.onerror = () => reject(tx.error || new Error('indexeddb_transaction_failed'));
  });
}

export async function createLocalPrintJob(input, { db } = {}) {
  const normalized = validatePrintJobInput(input);
  const database = db || await openSyncDatabase();
  const tx = database.transaction([STORE], 'readwrite');
  const store = tx.objectStore(STORE);
  let result = null;
  let mismatch = false;
  const request = store.get(normalized.jobId);
  request.onsuccess = () => {
    const existing = request.result;
    if (existing) {
      const same = existing.storeId === normalized.storeId
        && existing.invoiceId === normalized.invoiceId
        && existing.sourceDeviceId === normalized.sourceDeviceId
        && existing.targetDeviceId === normalized.targetDeviceId
        && JSON.stringify(existing.payload) === JSON.stringify(normalized.payload)
        && existing.paperWidthMm === normalized.paperWidthMm;
      if (!same) {
        mismatch = true;
        tx.abort();
        return;
      }
      result = existing;
      return;
    }
    result = {
      ...normalized,
      status: 'pending',
      attemptCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastError: null
    };
    store.add(result);
  };
  try {
    await txDone(tx);
  } catch (error) {
    if (!db) database.close();
    if (mismatch) fail('print_job_idempotency_payload_mismatch');
    throw error;
  }
  if (!db) database.close();
  return result;
}
export async function listLocalPrintJobs(
  { storeId, statuses = ['pending', 'sending', 'waiting_invoice', 'failed'] } = {},
  { db } = {}
) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction([STORE], 'readonly');
  const done = txDone(tx);
  const rows = await requestValue(tx.objectStore(STORE).getAll());
  await done;
  if (!db) database.close();
  return rows.filter(row =>
    (!storeId || row.storeId === storeId) && statuses.includes(row.status)
  ).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function updateLocalPrintJob(jobId, updater, { db } = {}) {
  const database = db || await openSyncDatabase();
  const tx = database.transaction([STORE], 'readwrite');
  const store = tx.objectStore(STORE);
  let next = null;
  const request = store.get(jobId);
  request.onsuccess = () => {
    const row = request.result;
    if (!row) return;
    next = updater(row);
    if (next === null) store.delete(jobId);
    else store.put({ ...next, updatedAt: new Date().toISOString() });
  };
  await txDone(tx);
  if (!db) database.close();
  return next;
}
export function markLocalPrintJobSending(jobId, options) {
  return updateLocalPrintJob(jobId, row => ({
    ...row, status: 'sending', attemptCount: row.attemptCount + 1, lastError: null
  }), options);
}

export function acknowledgeLocalPrintJob(jobId, options) {
  return updateLocalPrintJob(jobId, () => null, options);
}

export function failLocalPrintJob(jobId, reason, { retryable = true, ...options } = {}) {
  return updateLocalPrintJob(jobId, row => ({
    ...row,
    status: retryable ? 'pending' : 'failed',
    lastError: String(reason || 'print_job_sync_failed').slice(0, 1000)
  }), options);
}

export async function listWindowsPrintDevices(supabase, storeId) {
  requiredUuid(storeId, 'store_id');
  const { data, error } = await supabase
    .from('devices')
    .select('id, device_label, platform, last_seen_at')
    .eq('store_id', storeId)
    .eq('platform', 'windows')
    .is('deleted_at', null)
    .order('last_seen_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function flushLocalPrintJobs({ supabase, context, db } = {}) {
  if (!supabase || !context?.storeId || !context?.deviceId || !context?.userId) {
    fail('print_sync_context_required');
  }
  const jobs = await listLocalPrintJobs({
    storeId: context.storeId,
    statuses: ['pending', 'sending', 'waiting_invoice']
  }, { db });
  const results = [];
  for (const job of jobs) {
    const { data: invoice, error: invoiceError } = await supabase
      .from('invoices')
      .select('id, status, internal_number, external_number')
      .eq('id', job.invoiceId)
      .eq('store_id', job.storeId)
      .maybeSingle();
    if (invoiceError) {
      const networkFailure = !globalThis.navigator?.onLine
        || /fetch|network|timeout|offline|connection/i.test(invoiceError.message || '');
      await failLocalPrintJob(job.jobId, invoiceError.message, { retryable: true, db });
      results.push({ jobId: job.jobId, status: 'waiting_invoice', error: invoiceError });
      if (networkFailure) break;
      continue;
    }
    if (!invoice || !['posted', 'partially_paid', 'settled'].includes(invoice.status)) {
      await updateLocalPrintJob(job.jobId, row => ({ ...row, status: 'waiting_invoice' }), { db });
      results.push({ jobId: job.jobId, status: 'waiting_invoice' });
      continue;
    }

    const finalNumber = invoice.internal_number || invoice.external_number || job.payload?.meta?.invoiceNumber;
    const finalJob = await updateLocalPrintJob(job.jobId, row => ({
      ...row,
      payload: {
        ...row.payload,
        meta: { ...(row.payload?.meta || {}), invoiceNumber: finalNumber || String(row.invoiceId) }
      }
    }), { db });
    await markLocalPrintJobSending(job.jobId, { db });
    const { error } = await supabase.rpc('enqueue_invoice_print_job', {
      p_job_id: job.jobId,
      p_store_id: job.storeId,
      p_invoice_id: job.invoiceId,
      p_source_device_id: job.sourceDeviceId,
      p_target_device_id: job.targetDeviceId,
      p_payload: finalJob?.payload || job.payload,
      p_paper_width_mm: job.paperWidthMm
    });
    if (error) {
      const networkFailure = !globalThis.navigator?.onLine
        || /fetch|network|timeout|offline|connection/i.test(error.message || '');
      await failLocalPrintJob(job.jobId, error.message, { retryable: networkFailure, db });
      results.push({ jobId: job.jobId, status: networkFailure ? 'pending' : 'failed', error });
      if (networkFailure) break;
    } else {
      await acknowledgeLocalPrintJob(job.jobId, { db });
      results.push({ jobId: job.jobId, status: 'queued' });
    }
  }
  return results;
}
export async function listQueuedPrintJobs(supabase, targetDeviceId) {
  requiredUuid(targetDeviceId, 'target_device_id');
  const { data, error } = await supabase
    .from('print_jobs')
    .select('id, store_id, invoice_id, source_device_id, target_device_id, payload, paper_width_mm, status, created_at')
    .eq('target_device_id', targetDeviceId)
    .in('status', ['queued', 'claimed', 'print_started'])
    .order('created_at', { ascending: true })
    .limit(25);
  if (error) throw error;
  return data || [];
}

function claimStorageKey(jobId, targetDeviceId) {
  return 'hesab-man-print-claim:' + targetDeviceId + ':' + jobId;
}

export function getStoredPrintClaimToken(jobId, targetDeviceId) {
  try {
    return globalThis.localStorage?.getItem(claimStorageKey(jobId, targetDeviceId)) || null;
  } catch {
    return null;
  }
}

function storePrintClaimToken(jobId, targetDeviceId, token) {
  try {
    globalThis.localStorage?.setItem(claimStorageKey(jobId, targetDeviceId), token);
  } catch {
    // The caller still has the token in memory for the active attempt.
  }
}

export async function claimQueuedPrintJob(supabase, jobId, targetDeviceId, claimToken) {
  const id = requiredUuid(jobId, 'job_id');
  const deviceId = requiredUuid(targetDeviceId, 'target_device_id');
  const token = requiredUuid(claimToken || getStoredPrintClaimToken(id, deviceId) || createSyncUuid(), 'claim_token');
  storePrintClaimToken(id, deviceId, token);
  const { data, error } = await supabase.rpc('claim_invoice_print_job', {
    p_job_id: id,
    p_target_device_id: deviceId,
    p_claim_token: token
  });
  if (error) throw error;
  return Array.isArray(data) ? data[0] || null : data;
}

export async function startClaimedPrintJob(supabase, jobId, targetDeviceId, claimToken) {
  const { data, error } = await supabase.rpc('start_invoice_print_job', {
    p_job_id: requiredUuid(jobId, 'job_id'),
    p_target_device_id: requiredUuid(targetDeviceId, 'target_device_id'),
    p_claim_token: requiredUuid(claimToken, 'claim_token')
  });
  if (error) throw error;
  return data;
}

export async function finishClaimedPrintJob(supabase, jobId, targetDeviceId, claimToken, result, errorMessage = null) {
  const id = requiredUuid(jobId, 'job_id');
  const deviceId = requiredUuid(targetDeviceId, 'target_device_id');
  const token = requiredUuid(claimToken, 'claim_token');
  const { data, error } = await supabase.rpc('finish_invoice_print_job', {
    p_job_id: id,
    p_target_device_id: deviceId,
    p_claim_token: token,
    p_result: result,
    p_error: errorMessage
  });
  if (error) throw error;
  try {
    if (getStoredPrintClaimToken(id, deviceId) === token) {
      globalThis.localStorage?.removeItem(claimStorageKey(id, deviceId));
    }
  } catch {
    // A stale local claim token is harmless; server status is authoritative.
  }
  return data;
}
