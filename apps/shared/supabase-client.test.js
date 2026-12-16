import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseClient } from './supabase-client.js';
import { SUPABASE_JS_VERSION, SUPABASE_SDK_URL } from './supabase-config.js';

test('uses the pinned verified Supabase SDK version', () => {
  assert.equal(SUPABASE_JS_VERSION, '2.120.0');
  assert.match(SUPABASE_SDK_URL, /@supabase\/supabase-js@2\.120\.0\?bundle$/);
});

test('creates a client with persistent browser auth and a publishable key', async () => {
  let captured;
  const expectedClient = { marker: 'client' };
  const client = await createSupabaseClient({
    url: 'https://test-project.supabase.co',
    publishableKey: 'sb_publishable_test_key',
    storageKey: 'test-auth-key',
    loadSdk: async () => ({
      createClient: (...args) => {
        captured = args;
        return expectedClient;
      }
    })
  });
  assert.equal(client, expectedClient);
  assert.equal(captured[0], 'https://test-project.supabase.co');
  assert.equal(captured[1], 'sb_publishable_test_key');
  assert.equal(captured[2].auth.persistSession, true);
  assert.equal(captured[2].auth.autoRefreshToken, true);
  assert.equal(captured[2].auth.detectSessionInUrl, true);
  assert.equal(captured[2].auth.storageKey, 'test-auth-key');
});

test('rejects a service role or malformed key in public client configuration', async () => {
  let loaded = false;
  await assert.rejects(() => createSupabaseClient({
    url: 'https://test-project.supabase.co',
    publishableKey: 'service_role_secret',
    loadSdk: async () => {
      loaded = true;
      return { createClient() {} };
    }
  }), /publishable_key_required/);
  assert.equal(loaded, false);
});
