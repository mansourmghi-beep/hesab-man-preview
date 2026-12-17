import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePrintJobInput, claimQueuedPrintJob, finishClaimedPrintJob, getStoredPrintClaimToken } from './print-bridge-service.js';

const base = {
  jobId: 'd2b3c4d5-1111-4222-8333-123456789abc',
  storeId: 'a2b3c4d5-1111-4222-8333-123456789abc',
  invoiceId: 'e2b3c4d5-1111-4222-8333-123456789abc',
  sourceDeviceId: 'b2b3c4d5-1111-4222-8333-123456789abc',
  targetDeviceId: 'c2b3c4d5-1111-4222-8333-123456789abc',
  paperWidthMm: 58,
  payload: { kind: 'sale', text: 'رسید آزمایشی', total: 250000 }
};

test('validates and normalizes a stable offline print job envelope', () => {
  const result = validatePrintJobInput(base);
  assert.equal(result.jobId, base.jobId);
  assert.equal(result.paperWidthMm, 58);
  assert.equal(result.payload.total, 250000);
});

test('rejects invalid device relationships, paper sizes and non-JSON payloads', () => {
  assert.throws(() => validatePrintJobInput({ ...base, targetDeviceId: base.sourceDeviceId }), /print_source_and_target_must_differ/);
  assert.throws(() => validatePrintJobInput({ ...base, paperWidthMm: 76 }), /print_paper_width_invalid/);
  assert.throws(() => validatePrintJobInput({ ...base, paperWidthMm: 210 }), /print_paper_width_invalid/);
  assert.throws(() => validatePrintJobInput({ ...base, payload: { total: Infinity } }), /print_payload_number_invalid/);
  const circular = {};
  circular.self = circular;
  assert.throws(() => validatePrintJobInput({ ...base, payload: circular }), /print_payload_circular/);
});


test('print claim token survives uncertain retries and clears only after server acknowledgement', async () => {
  const previous = globalThis.localStorage;
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => values.has(key) ? values.get(key) : null,
      setItem: (key, value) => values.set(key, String(value)),
      removeItem: key => values.delete(key)
    }
  });
  const jobId = base.jobId;
  const targetDeviceId = base.targetDeviceId;
  const seen = [];
  const supabase = {
    rpc: async (name, args) => {
      seen.push({ name, args });
      return {
        data: name === 'claim_invoice_print_job' ? [{
          job_id: jobId, claim_token: args.p_claim_token, status: 'claimed'
        }] : true,
        error: null
      };
    }
  };
  try {
    const first = await claimQueuedPrintJob(supabase, jobId, targetDeviceId);
    const second = await claimQueuedPrintJob(supabase, jobId, targetDeviceId);
    assert.equal(first.claim_token, second.claim_token);
    assert.equal(getStoredPrintClaimToken(jobId, targetDeviceId), first.claim_token);
    await finishClaimedPrintJob(supabase, jobId, targetDeviceId, first.claim_token, 'printed');
    assert.equal(getStoredPrintClaimToken(jobId, targetDeviceId), null);
    assert.equal(seen.filter(call => call.name === 'claim_invoice_print_job').length, 2);
  } finally {
    if (previous === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: previous });
  }
});
