import {
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_STORAGE_KEY,
  SUPABASE_SDK_URL
} from './supabase-config.js';

let clientPromise;

function validateConfig(config) {
  if (typeof config?.url !== 'string' || !/^https:\/\//.test(config.url)) {
    throw new TypeError('supabase_project_url_required');
  }
  if (typeof config?.publishableKey !== 'string' || !config.publishableKey.startsWith('sb_publishable_')) {
    throw new TypeError('supabase_publishable_key_required');
  }
}

export async function createSupabaseClient({
  url = SUPABASE_URL,
  publishableKey = SUPABASE_PUBLISHABLE_KEY,
  storageKey = SUPABASE_STORAGE_KEY,
  loadSdk = () => import(SUPABASE_SDK_URL)
} = {}) {
  const config = { url, publishableKey };
  validateConfig(config);
  const sdk = await loadSdk();
  if (typeof sdk.createClient !== 'function') throw new TypeError('supabase_sdk_createClient_missing');
  const client = sdk.createClient(url, publishableKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey
    },
    global: {
      headers: { 'X-Client-Info': 'hesab-man-21-staging' }
    }
  });
  globalThis.HesabManSupabase = client;
  return client;
}

/** Lazily loads the network SDK only when an online auth/sync operation needs it. */
export function getSupabaseClient(options = {}) {
  if (options.loadSdk || options.url || options.publishableKey) return createSupabaseClient(options);
  if (!clientPromise) clientPromise = createSupabaseClient();
  return clientPromise;
}

export function resetSupabaseClientForTests() {
  clientPromise = undefined;
}
