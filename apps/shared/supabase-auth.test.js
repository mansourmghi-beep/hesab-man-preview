import test from 'node:test';
import assert from 'node:assert/strict';
import {
  signInWithEmail,
  signUpWithEmail,
  resumeSignedInUser,
  signOutCurrentDevice,
  updateAccountPassword
} from './supabase-auth.js';

function withLocalStorage(values, fn) {
  const previous = globalThis.localStorage;
  const map = new Map(Object.entries(values || {}));
  globalThis.localStorage = {
    getItem: key => map.has(key) ? map.get(key) : null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  };
  return Promise.resolve(fn(map)).finally(() => {
    if (previous === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previous;
  });
}

test('rejects invalid email before requesting a network client', async () => {
  await assert.rejects(() => signInWithEmail('not-an-email', 'password123'), /ایمیل معتبر/);
  await assert.rejects(() => signUpWithEmail('not-an-email', 'password123'), /ایمیل معتبر/);
});

test('rejects short passwords before requesting a network client', async () => {
  await assert.rejects(() => signUpWithEmail('test@example.com', 'short'), /حداقل ۸ کاراکتر/);
  await assert.rejects(() => updateAccountPassword('short'), /حداقل ۸ کاراکتر/);
});

test('resumes a cached device context offline without loading the remote SDK', async () => {
  const cached = {
    userId: 'user-1',
    storeId: 'store-1',
    deviceId: 'device-1',
    role: 'owner'
  };
  await withLocalStorage({
    'hesab-man-21-cloud-context-v1': JSON.stringify(cached)
  }, async () => {
    const context = await resumeSignedInUser({ online: false });
    assert.equal(context.offline, true);
    assert.equal(context.storeId, 'store-1');
    assert.equal(context.deviceId, 'device-1');
  });
});

test('returns null offline when there is no previously authenticated context', async () => {
  await withLocalStorage({}, async () => {
    assert.equal(await resumeSignedInUser({ online: false }), null);
  });
});

test('local sign-out clears cached context and local auth session while offline', async () => {
  await withLocalStorage({
    'hesab-man-21-cloud-context-v1': JSON.stringify({ userId: 'u', storeId: 's', deviceId: 'd' }),
    'hesab-man-21-auth-v1': 'cached-session'
  }, async map => {
    assert.equal(await signOutCurrentDevice({ online: false }), true);
    assert.equal(map.has('hesab-man-21-cloud-context-v1'), false);
    assert.equal(map.has('hesab-man-21-auth-v1'), false);
  });
});
