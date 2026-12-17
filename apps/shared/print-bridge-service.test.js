import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePrintJobInput } from './print-bridge-service.js';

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
  assert.throws(() => validatePrintJobInput({ ...base, payload: { total: Infinity } }), /print_payload_number_invalid/);
  const circular = {};
  circular.self = circular;
  assert.throws(() => validatePrintJobInput({ ...base, payload: circular }), /print_payload_circular/);
});
