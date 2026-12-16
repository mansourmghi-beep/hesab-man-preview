import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const sql = await readFile(new URL('../../supabase/staging/product-category-sync.sql', import.meta.url), 'utf8');

function functionBody(name) {
  const marker = `CREATE OR REPLACE FUNCTION private.${name}(`;
  const start = sql.indexOf(marker);
  assert.notEqual(start, -1, `missing private.${name}`);
  const end = sql.indexOf('$function$;', start);
  assert.notEqual(end, -1, `unterminated private.${name}`);
  return sql.slice(start, end + '$function$;'.length);
}

test('server master-data sync locks the target row and rejects stale revisions as explicit conflicts', () => {
  const body = functionBody('process_sync_inbox_core');
  assert.match(body, /select revision,\s*to_jsonb\(t\)\s*into v_current_revision,\s*v_server_payload[\s\S]*?from public\.products t[\s\S]*?for update/i);
  assert.match(body, /v_current_revision\s*<>\s*v_inbox\.base_revision/i);
  assert.match(body, /insert into public\.sync_conflicts\s*\(store_id,inbox_id,entity_table,entity_id,base_revision,server_revision,client_payload,server_payload\)/i);
  assert.match(body, /update public\.sync_inbox set status='conflict'[\s\S]*?revision_or_identity_conflict/i);
});

test('server invoice draft sync serializes same-invoice changes and preserves stale client payloads as conflicts', () => {
  const body = functionBody('apply_invoice_draft_sync_core');
  assert.match(body, /from public\.invoices t[\s\S]*?for update/i);
  assert.match(body, /v_rev\s*<>\s*v\.base_revision/i);
  assert.match(body, /insert into public\.sync_conflicts[\s\S]*?invoice_draft_revision_conflict/i);
  assert.match(body, /client_payload,server_payload[\s\S]*?v\.payload,v_server/i);
});

test('offline payment replay locks its invoice and checks the remaining balance before creating a payment', () => {
  const body = functionBody('apply_offline_invoice_payment_core');
  assert.match(body, /from public\.invoices[\s\S]*?for update/i);
  assert.match(body, /v_allocated\s*\+\s*v_amount\s*>\s*inv\.total_toman/i);
  assert.match(body, /raise exception 'payment_exceeds_invoice_balance'/i);
  assert.ok(body.indexOf('payment_exceeds_invoice_balance') < body.indexOf('insert into public.payments'));
});
