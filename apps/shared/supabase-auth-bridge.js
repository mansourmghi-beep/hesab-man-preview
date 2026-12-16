import * as Auth from './supabase-auth.js';

const api = Object.freeze({ ...Auth });
globalThis.HesabManAuth = api;

if (typeof document !== 'undefined') {
  document.dispatchEvent(new CustomEvent('hesabman:auth-ready'));
}

export default api;
