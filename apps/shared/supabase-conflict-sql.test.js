import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const sql = await readFile(new URL('../../supabase/staging/product-category-sync.sql', import.meta.url), 'utf8');

function functionBody(name) {
  const marker = `CREATE OR REPLACE FUNCTION private.${name}(`;
  const start = sql.indexOf(marker);
  assert.notEqual(start, -1, `missing private.${name}`);
  const open = sql.indexOf('$function
}

test('server master-data sync locks the target row and rejects stale revisions as explicit conflicts', () => {
  const body = functionBody('process_sync_inbox_core');
  assert.match(body, /select revision,\s*to_jsonb\(t\)\s*into v_current_revision,\s*v_server_payload[\s\S]*?from public\.products t[\s\S]*?for update/i);
  assert.match(body, /v_current_revision\s*<>\s*v_inbox\.base_revision/i);
  assert.match(body, /insert into public\.sync_conflicts\s*\(store_id,inbox_id,entity_table,entity_id,base_revision,server_revision,client_payload,server_payload\)/i);
  assert.match(body, /update public\.sync_inbox set status='conflict'[\s\S]*?revision_or_identity_conflict/i);
  assert.match(body, /client_payload,server_payload[\s\S]*?v_inbox\.payload,v_server_payload/i);
});
, start + marker.length);
  assert.notEqual(open, -1, `missing function body for private.${name}`);
  const end = sql.indexOf('$function
}

test('server master-data sync locks the target row and rejects stale revisions as explicit conflicts', () => {
  const body = functionBody('process_sync_inbox_core');
  assert.match(body, /select revision,\s*to_jsonb\(t\)\s*into v_current_revision,\s*v_server_payload[\s\S]*?from public\.products t[\s\S]*?for update/i);
  assert.match(body, /v_current_revision\s*<>\s*v_inbox\.base_revision/i);
  assert.match(body, /insert into public\.sync_conflicts\s*\(store_id,inbox_id,entity_table,entity_id,base_revision,server_revision,client_payload,server_payload\)/i);
  assert.match(body, /update public\.sync_inbox set status='conflict'[\s\S]*?revision_or_identity_conflict/i);
  assert.match(body, /client_payload,server_payload[\s\S]*?v_inbox\.payload,v_server_payload/i);
});
, open + '$function
}

test('server master-data sync locks the target row and rejects stale revisions as explicit conflicts', () => {
  const body = functionBody('process_sync_inbox_core');
  assert.match(body, /select revision,\s*to_jsonb\(t\)\s*into v_current_revision,\s*v_server_payload[\s\S]*?from public\.products t[\s\S]*?for update/i);
  assert.match(body, /v_current_revision\s*<>\s*v_inbox\.base_revision/i);
  assert.match(body, /insert into public\.sync_conflicts\s*\(store_id,inbox_id,entity_table,entity_id,base_revision,server_revision,client_payload,server_payload\)/i);
  assert.match(body, /update public\.sync_inbox set status='conflict'[\s\S]*?revision_or_identity_conflict/i);
  assert.match(body, /client_payload,server_payload[\s\S]*?v_inbox\.payload,v_server_payload/i);
});
.length);
  assert.notEqual(end, -1, `unterminated private.${name}`);
  return sql.slice(start, end);
}

test('server master-data sync locks the target row and rejects stale revisions as explicit conflicts', () => {
  const body = functionBody('process_sync_inbox_core');
  assert.match(body, /select revision,\s*to_jsonb\(t\)\s*into v_current_revision,\s*v_server_payload[\s\S]*?from public\.products t[\s\S]*?for update/i);
  assert.match(body, /v_current_revision\s*<>\s*v_inbox\.base_revision/i);
  assert.match(body, /insert into public\.sync_conflicts\s*\(store_id,inbox_id,entity_table,entity_id,base_revision,server_revision,client_payload,server_payload\)/i);
  assert.match(body, /update public\.sync_inbox set status='conflict'[\s\S]*?revision_or_identity_conflict/i);
  assert.match(body, /client_payload,server_payload[\s\S]*?v_inbox\.payload,v_server_payload/i);
});
