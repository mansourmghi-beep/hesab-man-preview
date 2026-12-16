import * as Auth from '../shared/supabase-auth.js';

let mode = 'signin';
let busy = false;

const byId = id => document.getElementById(id);
function setMessage(message, isError = false) {
  const node = byId('desktopAuthMessage');
  if (node) {
    node.textContent = message || '';
    node.style.color = isError ? '#a44732' : '#36734d';
  }
}
function setMode(nextMode) {
  mode = nextMode;
  const signup = mode === 'signup';
  byId('desktopAuthConfirmWrap').hidden = !signup;
  byId('desktopAuthPassword').autocomplete = signup ? 'new-password' : 'current-password';
  byId('desktopAuthSubmit').textContent = signup ? 'ساخت حساب' : 'ورود';
  byId('desktopAuthModeToggle').textContent = signup ? 'قبلاً حساب دارید؟ ورود' : 'حساب ندارید؟ ثبت‌نام کنید';
  setMessage('');
}
function openShell(userContext) {
  globalThis.HesabManContext = userContext;
  byId('desktopAuthGate').hidden = true;
  byId('desktopShell').hidden = false;
  if (userContext?.offline) setMessage('در حالت آفلاین هستید؛ تغییرات در صف محلی ذخیره می‌شوند.');
  document.dispatchEvent(new CustomEvent('hesabman:desktop-authenticated', { detail: userContext }));
}
async function beginAuth() {
  try {
    const userContext = await Auth.resumeSignedInUser();
    if (userContext) openShell(userContext);
    else byId('desktopAuthGate').hidden = false;
  } catch (error) {
    byId('desktopAuthGate').hidden = false;
    setMessage(error?.message || 'اتصال به سرویس ورود ممکن نشد.', true);
  }
}
async function submitAuth(event) {
  event.preventDefault();
  if (busy) return;
  const email = byId('desktopAuthEmail').value.trim();
  const password = byId('desktopAuthPassword').value;
  const confirmation = byId('desktopAuthConfirm').value;
  if (mode === 'signup' && password !== confirmation) {
    setMessage('تکرار رمز عبور یکسان نیست.', true);
    return;
  }
  busy = true;
  const button = byId('desktopAuthSubmit');
  button.disabled = true;
  setMessage('در حال بررسی اطلاعات ورود…');
  try {
    const result = mode === 'signup'
      ? await Auth.signUpWithEmail(email, password)
      : await Auth.signInWithEmail(email, password);
    if (result?.needsEmailConfirmation) {
      setMode('signin');
      byId('desktopAuthEmail').value = email;
      setMessage('حساب ایجاد شد. ایمیل تأیید را بررسی کنید؛ سپس وارد شوید.');
    } else {
      openShell(result);
    }
  } catch (error) {
    setMessage(error?.message || 'ورود انجام نشد. اتصال اینترنت و اطلاعات را بررسی کنید.', true);
  } finally {
    busy = false;
    button.disabled = false;
  }
}
async function lockAuth() {
  try {
    await Auth.signOutCurrentDevice();
  } catch (error) {
    setMessage(error?.message || 'خروج محلی انجام شد؛ ارتباط سرور کامل نشد.', true);
  }
  globalThis.HesabManContext = null;
  byId('desktopShell').hidden = true;
  byId('desktopAuthGate').hidden = false;
  byId('desktopAuthEmail').value = '';
  byId('desktopAuthPassword').value = '';
}
globalThis.HesabManAuth = Auth;
globalThis.setDesktopAuthMessage = setMessage;
globalThis.openDesktopShell = openShell;
globalThis.lockDesktopAuth = lockAuth;
byId('desktopAuthModeToggle').addEventListener('click', () => setMode(mode === 'signin' ? 'signup' : 'signin'));
byId('desktopAuthForm').addEventListener('submit', submitAuth);
document.dispatchEvent(new CustomEvent('hesabman:auth-ready'));
void beginAuth();
