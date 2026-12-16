import { supabase } from './supabase-client.js';

const DEVICE_KEY_PREFIX = 'hesab-man-21-device-v1-';
const DEFAULT_STORE_NAME = 'گالری پرشین';
const CONTEXT_STORAGE_KEY = 'hesab-man-21-cloud-context-v1';

function saveContext(context) {
  localStorage.setItem(CONTEXT_STORAGE_KEY, JSON.stringify(context));
}

function readCachedContext() {
  try { return JSON.parse(localStorage.getItem(CONTEXT_STORAGE_KEY) || 'null'); }
  catch { return null; }
}

function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16),
    hex.slice(16, 20), hex.slice(20)
  ].join('-');
}

function devicePlatform() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macos';
  return 'web';
}

function deviceLabel(platform) {
  const labels = {
    ios: 'دستگاه اپل',
    android: 'دستگاه اندروید',
    windows: 'ویندوز',
    macos: 'مک',
    web: 'مرورگر وب'
  };
  return labels[platform] || 'دستگاه دیگر';
}

function deviceIdForStore(storeId) {
  const key = DEVICE_KEY_PREFIX + storeId;
  let id = localStorage.getItem(key);
  if (!id) {
    id = uuid();
    localStorage.setItem(key, id);
  }
  return id;
}

async function ensureStoreContext(user) {
  if (!user?.id) throw new Error('کاربر واردشده معتبر نیست.');

  let { data: memberships, error: membershipError } = await supabase
    .from('store_members')
    .select('store_id, role, created_at')
    .eq('user_id', user.id)
    .is('deleted_at', null)
    .order('created_at', { ascending: true })
    .limit(1);

  if (membershipError) throw membershipError;

  let storeId = memberships?.[0]?.store_id || null;
  let role = memberships?.[0]?.role || null;

  if (!storeId) {
    const { data: ownedStores, error: ownedError } = await supabase
      .from('stores')
      .select('id, name')
      .eq('owner_user_id', user.id)
      .is('deleted_at', null)
      .order('created_at', { ascending: true })
      .limit(1);

    if (ownedError) throw ownedError;

    let store = ownedStores?.[0] || null;
    if (!store) {
      const { data: createdStore, error: createStoreError } = await supabase
        .from('stores')
        .insert({
          name: DEFAULT_STORE_NAME,
          owner_user_id: user.id,
          currency_code: 'TOMAN',
          currency_display: 'TOMAN',
          timezone: 'Asia/Tehran',
          settings: {}
        })
        .select('id, name')
        .single();

      if (createStoreError) throw createStoreError;
      store = createdStore;
    }

    storeId = store.id;

    const { data: ownerMembership, error: ownerLookupError } = await supabase
      .from('store_members')
      .select('id, role')
      .eq('store_id', storeId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (ownerLookupError) throw ownerLookupError;

    if (!ownerMembership) {
      const { error: addOwnerError } = await supabase
        .from('store_members')
        .insert({ store_id: storeId, user_id: user.id, role: 'owner' });
      if (addOwnerError) throw addOwnerError;
    }
    role = ownerMembership?.role || 'owner';
  }

  const deviceId = deviceIdForStore(storeId);
  const platform = devicePlatform();
  const now = new Date().toISOString();

  const { data: existingDevice, error: deviceLookupError } = await supabase
    .from('devices')
    .select('id')
    .eq('id', deviceId)
    .eq('store_id', storeId)
    .maybeSingle();

  if (deviceLookupError) throw deviceLookupError;

  if (existingDevice) {
    const { error: updateDeviceError } = await supabase
      .from('devices')
      .update({
        last_seen_at: now,
        device_label: deviceLabel(platform),
        platform
      })
      .eq('id', deviceId)
      .eq('store_id', storeId);
    if (updateDeviceError) throw updateDeviceError;
  } else {
    const { error: createDeviceError } = await supabase
      .from('devices')
      .insert({
        id: deviceId,
        store_id: storeId,
        user_id: user.id,
        device_label: deviceLabel(platform),
        platform,
        last_seen_at: now
      });
    if (createDeviceError) throw createDeviceError;
  }

  const context = Object.freeze({
    userId: user.id,
    email: user.email || '',
    storeId,
    deviceId,
    role: role || 'owner',
    offline: false
  });
  saveContext(context);
  return context;
}

export async function signInWithEmail(email, password) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail || !password) throw new Error('ایمیل و رمز عبور را وارد کنید.');

  const { data, error } = await supabase.auth.signInWithPassword({
    email: normalizedEmail,
    password
  });
  if (error) throw error;

  const context = await ensureStoreContext(data.user);
  return Object.freeze({ ...context, session: data.session });
}

export async function signUpWithEmail(email, password) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail || !password) throw new Error('ایمیل و رمز عبور را وارد کنید.');
  if (password.length < 8) throw new Error('رمز عبور باید حداقل ۸ کاراکتر باشد.');

  const redirectTo = window.location.href.split(/[?#]/)[0];
  const { data, error } = await supabase.auth.signUp({
    email: normalizedEmail,
    password,
    options: { emailRedirectTo: redirectTo }
  });
  if (error) throw error;

  if (!data.session || !data.user) {
    return Object.freeze({
      needsEmailConfirmation: true,
      email: normalizedEmail
    });
  }

  const context = await ensureStoreContext(data.user);
  return Object.freeze({ ...context, session: data.session });
}

export async function resumeSignedInUser() {
  const cached = readCachedContext();
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    if (!data.session) return null;

    if (!navigator.onLine && cached?.userId === data.session.user?.id) {
      return Object.freeze({ ...cached, offline: true });
    }

    try {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;
      if (!userData.user) throw new Error('نشست کاربری معتبر نیست.');
      return await ensureStoreContext(userData.user);
    } catch (error) {
      if (cached?.userId === data.session.user?.id) {
        return Object.freeze({ ...cached, offline: true });
      }
      throw error;
    }
  } catch (error) {
    if (!navigator.onLine && cached?.userId && cached?.storeId && cached?.deviceId) {
      return Object.freeze({ ...cached, offline: true });
    }
    throw error;
  }
}

export async function signOutCurrentDevice() {
  const { error } = await supabase.auth.signOut({ scope: 'local' });
  if (error) throw error;
  localStorage.removeItem(CONTEXT_STORAGE_KEY);
}

export async function updateAccountPassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('رمز عبور جدید باید حداقل ۸ کاراکتر باشد.');
  }
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
}

export function onAuthStateChange(callback) {
  const { data } = supabase.auth.onAuthStateChange(callback);
  return () => data.subscription.unsubscribe();
}
