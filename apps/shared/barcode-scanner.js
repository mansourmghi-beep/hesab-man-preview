/**
 * Shared offline-capable camera barcode scanner.
 * html5-qrcode is vendored locally; camera access requires HTTPS and user permission.
 */
let activeScan = null;
let sequence = 0;

function stopScanner(state) {
  if (!state || state.closed) return Promise.resolve();
  state.closed = true;
  if (activeScan === state) activeScan = null;
  document.removeEventListener('keydown', state.onKeyDown);
  state.cancelButton?.removeEventListener('click', state.onCancel);
  return Promise.resolve(state.scanner?.stop())
    .catch(() => {})
    .then(() => state.scanner?.clear?.())
    .catch(() => {})
    .then(() => state.overlay?.remove());
}

export function scanBarcode({ title = 'اسکن بارکد کالا', facingMode = 'environment' } = {}) {
  if (activeScan) return Promise.reject(new Error('barcode_scanner_already_open'));
  if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return Promise.reject(new Error('barcode_camera_requires_secure_context'));
  }
  if (typeof globalThis.Html5Qrcode !== 'function') {
    return Promise.reject(new Error('barcode_scanner_library_unavailable'));
  }

  return new Promise((resolve, reject) => {
    const id = 'hesabManBarcodeScanner' + (++sequence);
    const overlay = document.createElement('div');
    overlay.id = id;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', title);
    overlay.style.cssText = 'position:fixed;inset:0;z-index:10050;background:rgba(8,22,32,.88);display:flex;align-items:center;justify-content:center;padding:16px;direction:rtl;';
    overlay.innerHTML = [
      '<section style="width:min(520px,100%);background:#fff;color:#172b3a;border-radius:16px;padding:16px;box-shadow:0 20px 70px #0005">',
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px">',
      '<strong style="font:700 15px Tahoma,sans-serif"></strong>',
      '<button type="button" data-cancel style="border:0;background:#edf1f3;border-radius:9px;padding:9px 13px;font:600 13px Tahoma,sans-serif">بستن</button>',
      '</div>',
      '<div data-reader style="width:100%;min-height:220px;overflow:hidden;border-radius:12px;background:#111"></div>',
      '<p data-status role="status" style="font:12px/2 Tahoma,sans-serif;color:#667785;margin:10px 0 0">دوربین پشت را مقابل بارکد نگه دارید.</p>',
      '</section>'
    ].join('');
    overlay.querySelector('strong').textContent = title;
    const reader = overlay.querySelector('[data-reader]');
    const status = overlay.querySelector('[data-status]');
    const cancelButton = overlay.querySelector('[data-cancel]');
    document.body.appendChild(overlay);

    reader.id = id + '-reader';
    const formats = globalThis.Html5QrcodeSupportedFormats;
    const supported = formats ? [
      formats.EAN_13, formats.EAN_8, formats.UPC_A, formats.UPC_E,
      formats.CODE_128, formats.CODE_39, formats.ITF, formats.CODABAR
    ].filter(value => value !== undefined) : undefined;
    const scannerOptions = { verbose: false };
    if (supported?.length) scannerOptions.formatsToSupport = supported;
    const scanner = new globalThis.Html5Qrcode(reader.id, scannerOptions);
    const state = {
      scanner, overlay, cancelButton, closed: false,
      onCancel: null, onKeyDown: null
    };
    activeScan = state;

    const finish = async value => {
      if (state.closed) return;
      await stopScanner(state);
      resolve(value);
    };
    const fail = async error => {
      if (state.closed) return;
      await stopScanner(state);
      reject(error instanceof Error ? error : new Error(String(error || 'barcode_camera_failed')));
    };
    state.onCancel = () => { void finish(null); };
    state.onKeyDown = event => {
      if (event.key === 'Escape') { event.preventDefault(); void finish(null); }
    };
    cancelButton.addEventListener('click', state.onCancel);
    document.addEventListener('keydown', state.onKeyDown);

    const config = { fps: 10, qrbox: { width: 280, height: 150 }, disableFlip: false };

    scanner.start(
      { facingMode: facingMode === 'user' ? 'user' : 'environment' },
      config,
      decodedText => { void finish(String(decodedText || '').trim()); },
      () => {}
    ).catch(error => {
      status.textContent = 'دوربین در دسترس نیست یا اجازهٔ دسترسی داده نشده است.';
      void fail(error || new Error('barcode_camera_start_failed'));
    });
  });
}

export async function closeBarcodeScanner() {
  if (activeScan) {
    const state = activeScan;
    await stopScanner(state);
  }
}


export function normalizeBarcode(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, '')
    .trim();
}
