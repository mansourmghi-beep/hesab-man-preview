import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const base = new URL('../../supabase/migrations/', import.meta.url);
const bridge = readFileSync(new URL('20261217105437_phone_to_windows_print_bridge.sql', base), 'utf8');
const hardening = readFileSync(new URL('20261217105541_harden_print_job_membership_checks.sql', base), 'utf8');

test('print queue table is RLS protected and exposes no direct client writes', () => {
  assert.match(bridge, /create table public\\.print_jobs/i);
  assert.match(bridge, /alter table public\\.print_jobs enable row level security/i);
  assert.match(bridge, /revoke all on table public\\.print_jobs from anon, authenticated/i);
  assert.match(bridge, /grant select on table public\\.print_jobs to authenticated/i);
  assert.match(bridge, /create policy print_jobs_device_or_manager_read[\\s\\S]*private\\.is_store_member\\(store_id\\)/i);
});

test('enqueue RPC validates membership, source ownership, target Windows device and posted invoice', () => {
  assert.match(bridge, /private\\.has_store_role\\(p_store_id,[\\s\\S]*'cashier'/i);
  assert.match(bridge, /d\\.user_id = v_user_id[\\s\\S]*d\\.id = p_source_device_id/i);
  assert.match(bridge, /d\\.platform = 'windows'[\\s\\S]*d\\.id = p_target_device_id/i);
  assert.match(bridge, /i\\.status in \\('posted', 'partially_paid', 'settled'\\)/i);
  assert.match(bridge, /on conflict \\(id\\) do nothing[\\s\\S]*print_job_idempotency_payload_mismatch/i);
});

test('claim, start and finish RPCs lock the job and recheck active membership and device ownership', () => {
  for (const fn of ['claim_invoice_print_job', 'start_invoice_print_job', 'finish_invoice_print_job']) {
    const start = hardening.indexOf('create or replace function public.' + fn);
    assert.notEqual(start, -1, fn + ' migration definition missing');
    const next = hardening.indexOf('create or replace function public.', start + 1);
    const body = hardening.slice(start, next === -1 ? hardening.length : next);
    assert.match(body, /for update/i, fn + ' must lock the print job');
    assert.match(body, /private\\.is_store_member\\(v_job\\.store_id\\)/i, fn + ' must recheck membership');
    assert.match(body, /d\\.user_id = v_user_id/i, fn + ' must verify target device ownership');
    assert.match(body, /d\\.platform = 'windows'/i, fn + ' must verify Windows platform');
  }
});

test('print RPCs are unavailable to anon and public roles', () => {
  for (const fn of ['enqueue_invoice_print_job', 'claim_invoice_print_job', 'start_invoice_print_job', 'finish_invoice_print_job']) {
    assert.match(bridge, new RegExp('revoke all on function public\\\\.' + fn + '\\\\(', 'i'));
    assert.match(bridge, new RegExp('grant execute on function public\\\\.' + fn + '\\\\(.* to authenticated', 'i'));
  }
});
