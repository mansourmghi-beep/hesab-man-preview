import test from 'node:test';
import assert from 'node:assert/strict';
import { scanBarcode } from './barcode-scanner.js';

function installBrowserMocks() {
  const original = {
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    isSecureContext: Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext'),
    Html5Qrcode: Object.getOwnPropertyDescriptor(globalThis, 'Html5Qrcode'),
    Html5QrcodeSupportedFormats: Object.getOwnPropertyDescriptor(globalThis, 'Html5QrcodeSupportedFormats')
  };
  let decode;
  let cameraConfig;
  let removed = false;
  const elements = {};
  const element = () => ({
    id: '',
    textContent: '',
    style: {},
    addEventListener() {},
    removeEventListener() {}
  });
  const document = {
    body: { appendChild() {} },
    createElement() {
      const overlay = {
        style: {},
        setAttribute() {},
        querySelector(selector) {
          if (!elements[selector]) elements[selector] = element();
          return elements[selector];
        },
        remove() { removed = true; }
      };
      return overlay;
    },
    addEventListener() {},
    removeEventListener() {}
  };
  class FakeHtml5Qrcode {
    constructor() {}
    start(camera, config, onDecode) {
      cameraConfig = camera;
      decode = onDecode;
      return Promise.resolve();
    }
    stop() { return Promise.resolve(); }
    clear() { return Promise.resolve(); }
  }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => ({}) } }
  });
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(globalThis, 'Html5Qrcode', { configurable: true, value: FakeHtml5Qrcode });
  Object.defineProperty(globalThis, 'Html5QrcodeSupportedFormats', { configurable: true, value: undefined });
  return {
    get cameraConfig() { return cameraConfig; },
    get removed() { return removed; },
    decode(value) { decode(value); },
    restore() {
      for (const [key, descriptor] of Object.entries(original)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    }
  };
}

for (const [label, facingMode, expected] of [
  ['mobile default', undefined, 'environment'],
  ['Windows webcam', 'user', 'user']
]) {
  test('barcode scanner selects the ' + label + ' camera', async () => {
    const browser = installBrowserMocks();
    try {
      const pending = scanBarcode({ facingMode });
      await Promise.resolve();
      assert.deepEqual(browser.cameraConfig, { facingMode: expected });
      browser.decode('  1234567890123  ');
      assert.equal(await pending, '1234567890123');
      assert.equal(browser.removed, true);
    } finally {
      browser.restore();
    }
  });
}
