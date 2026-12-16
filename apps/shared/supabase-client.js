import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.120.1?bundle';
import {
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY
} from './supabase-config.js';

export const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY,
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storageKey: 'hesab-man-21-auth-v1'
    },
    global: {
      headers: { 'X-Client-Info': 'hesab-man-21-staging' }
    }
  }
);

globalThis.HesabManSupabase = supabase;
