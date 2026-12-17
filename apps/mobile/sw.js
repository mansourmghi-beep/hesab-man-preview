const CACHE = 'hesab-man-mobile-staging-v21-v12';
const SUPABASE_SDK = 'https://esm.sh/@supabase/supabase-js@2.120.0?bundle';
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  '../../apple-touch-icon.png',
  '../../icon.svg',
  '../../icon-192.png',
  '../../icon-512.png',
  '../shared/core-bridge.js',
  '../shared/legacy-adapter.js',
  '../shared/legacy-id-map.js',
  '../shared/legacy-return-adapter.js',
  '../shared/supabase-config.js',
  '../shared/supabase-client.js',
  '../shared/supabase-auth.js',
  '../shared/supabase-auth-bridge.js',
  '../shared/sync-queue.js',
  '../shared/supabase-sync.js',
  '../shared/offline-repository.js',
  '../shared/product-service.js',
  '../shared/stock-service.js',
  '../shared/operations-service.js',
  '../shared/reports-service.js',
  '../shared/invoice-service.js',
  '../shared/checks-service.js',
  '../shared/payment-reversal-service.js',
  '../shared/backup-service.js',
  '../shared/barcode-scanner.js',
  '../shared/print-layout.js',
  '../shared/print-bridge-service.js',
  '../shared/vendor/html5-qrcode-2.3.9.min.js',
  '../shared/legacy-invoice-mirror.js',
  '../../packages/accounting-core/index.js',
  '../../packages/accounting-core/money.js',
  '../../packages/accounting-core/dates.js',
  '../../packages/accounting-core/discounts.js',
  '../../packages/accounting-core/invoices.js',
  '../../packages/accounting-core/payments.js',
  '../../packages/accounting-core/inventory.js',
  '../../packages/accounting-core/returns.js',
  '../../packages/accounting-core/suppliers.js',
  '../../packages/accounting-core/expenses.js',
  '../../packages/accounting-core/staff.js',
  '../../packages/accounting-core/reports.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(cache => cache.add(SUPABASE_SDK).catch(() => null))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith('hesab-man-mobile-staging-v21-') && key !== CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request).then((cached) =>
      cached || fetch(event.request).catch(() => {
        if (event.request.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      })
    )
  );
});
