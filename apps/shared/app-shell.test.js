import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { SUPABASE_JS_VERSION, SUPABASE_SDK_URL } from './supabase-config.js';

const mobilePath = fileURLToPath(new URL('../mobile/index.html', import.meta.url));
const desktopPath = fileURLToPath(new URL('../desktop/index.html', import.meta.url));
const mobileSwPath = fileURLToPath(new URL('../mobile/sw.js', import.meta.url));
const desktopSwPath = fileURLToPath(new URL('../desktop/sw.js', import.meta.url));
const supabaseConfigPath = fileURLToPath(new URL('./supabase-config.js', import.meta.url));
const supabaseAuthPath = fileURLToPath(new URL('./supabase-auth.js', import.meta.url));

async function read(path) {
  return readFile(path, 'utf8');
}

test('mobile and desktop shells load the same shared core bridge', async () => {
  const [mobile, desktop] = await Promise.all([read(mobilePath), read(desktopPath)]);
  const bridgeTag = '<script type="module" src="../shared/core-bridge.js"></script>';
  assert.ok(mobile.includes(bridgeTag), 'mobile shell must load shared core bridge');
  assert.ok(desktop.includes(bridgeTag), 'desktop shell must load shared core bridge');
});

test('mobile invoice save handlers call the shared invoice adapter', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /core\.prepareLegacyInvoice\(\{\s*type:\s*'sale'/);
  assert.match(mobile, /core\.prepareLegacyInvoice\(\{\s*type:\s*'purchase'/);
  assert.match(mobile, /costTotal:\s*calculation\.costTotal/);
  assert.match(mobile, /core\.prepareLegacyReturn\(\{/);
  assert.match(mobile, /previousReturns:\s*invoices\.filter/);
});

test('mobile sale settlement uses shared payment ledger calculation', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /core\.calculateLegacyPaymentStatus\(/);
});

test('mobile dashboard excludes unsettled sales from today total', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /i\.type === 'sale' && saleIsSettled\(i\)/);
});

test('mobile classic inline script remains syntactically valid', async () => {
  const mobile = await read(mobilePath);
  const match = /<script>([\s\S]*?)<\/script>/i.exec(mobile);
  assert.ok(match, 'classic inline script must exist');
  assert.doesNotThrow(() => new vm.Script(match[1]), 'mobile inline script must parse');
});


test('both offline caches include the shared bridge and every core module', async () => {
  const [mobileSw, desktopSw] = await Promise.all([read(mobileSwPath), read(desktopSwPath)]);
  const assets = [
    'core-bridge.js', 'legacy-adapter.js', 'legacy-return-adapter.js', 'sync-queue.js', 'checks-service.js', 'accounting-core/index.js',
    'accounting-core/money.js', 'accounting-core/dates.js',
    'accounting-core/discounts.js', 'accounting-core/invoices.js',
    'accounting-core/payments.js', 'accounting-core/inventory.js',
    'accounting-core/returns.js', 'accounting-core/suppliers.js',
    'accounting-core/expenses.js', 'accounting-core/staff.js',
    'accounting-core/reports.js', 'reports-service.js'
  ];
  for (const asset of assets) {
    assert.ok(mobileSw.includes(asset), 'mobile cache missing ' + asset);
    assert.ok(desktopSw.includes(asset), 'desktop cache missing ' + asset);
  }
});

test('mobile and desktop service workers have separate staging cache namespaces', async () => {
  const [mobileSw, desktopSw] = await Promise.all([read(mobileSwPath), read(desktopSwPath)]);
  assert.match(mobileSw, /hesab-man-mobile-staging-v21-/);
  assert.match(desktopSw, /hesab-man-desktop-staging-v21-/);
  assert.doesNotThrow(() => new vm.Script(mobileSw));
  assert.doesNotThrow(() => new vm.Script(desktopSw));
});


test('desktop shell registers its own offline service worker', async () => {
  const desktop = await read(desktopPath);
  assert.match(desktop, /navigator\.serviceWorker\.register\('sw\.js'\)/);
});


test('mobile return handler delegates to the shared return adapter', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /async function saveReturn\(id,\s*shouldPrint=false\)/);
  assert.match(mobile, /core\.prepareLegacyReturn\(/);
  assert.doesNotMatch(mobile, /async async function saveReturn/);
  assert.match(mobile, /Number\.isSafeInteger\(Number\(it\.finalAmount\)\)/);
});


test('mobile date validation delegates to strict shared Jalali calendar rules', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /core\.parseJalaliDate\(value\)/);
  assert.match(mobile, /core\.jalaliToGregorian\(parsed\.iso\)/);
});


test('mobile and desktop shells load the shared Supabase auth bridge', async () => {
  const [mobile, desktop] = await Promise.all([read(mobilePath), read(desktopPath)]);
  const tag = '<script type="module" src="../shared/supabase-auth-bridge.js"></script>';
  assert.ok(mobile.includes(tag));
  assert.ok(desktop.includes(tag));
});

test('Supabase client config uses only the project publishable key and a pinned SDK', async () => {
  const config = await read(supabaseConfigPath);
  assert.match(config, /https:\/\/zffbutoezsekpjuofgol\.supabase\.co/);
  assert.match(config, /sb_publishable_/);
  assert.doesNotMatch(config, /sb_secret_|service_role/i);
  assert.ok(config.includes(SUPABASE_JS_VERSION));
  assert.ok(config.includes(SUPABASE_SDK_URL));
});

test('auth module creates an owner store and per-device registration after login', async () => {
  const auth = await read(supabaseAuthPath);
  assert.match(auth, /signInWithPassword/);
  assert.match(auth, /signUp\(/);
  assert.match(auth, /from\('store_members'\)/);
  assert.match(auth, /from\('stores'\)/);
  assert.match(auth, /from\('devices'\)/);
  assert.match(auth, /signOut\(\{ scope: 'local' \}\)/);
});

test('offline caches include Supabase auth modules and optional pinned SDK', async () => {
  const [mobileSw, desktopSw] = await Promise.all([read(mobileSwPath), read(desktopSwPath)]);
  for (const asset of [
    'supabase-config.js', 'supabase-client.js',
    'supabase-auth.js', 'supabase-auth-bridge.js', 'supabase-sync.js', 'offline-repository.js', 'product-service.js', 'stock-service.js', 'legacy-id-map.js', 'operations-service.js'
  ]) {
    assert.ok(mobileSw.includes(asset));
    assert.ok(desktopSw.includes(asset));
  }
  assert.ok(mobileSw.includes(SUPABASE_SDK_URL));
  assert.ok(desktopSw.includes(SUPABASE_SDK_URL));
});


test('mobile auth gate requests email and password and offers registration', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /id="authEmail" type="email"/);
  assert.match(mobile, /id="authPassword" type="password"/);
  assert.match(mobile, /id="authModeToggle"/);
  assert.match(mobile, /auth\.signInWithEmail\(email, password\)/);
  assert.match(mobile, /auth\.signUpWithEmail\(email, password\)/);
});

test('app does not retain the old device-only password verifier flow', async () => {
  const mobile = await read(mobilePath);
  assert.doesNotMatch(mobile, /hesabManAuthV1/);
  assert.doesNotMatch(mobile, /authDerive\(password/);
});


test('mobile and desktop shells load the shared Supabase auth bridge', async () => {
  const [mobile, desktop] = await Promise.all([read(mobilePath), read(desktopPath)]);
  const authTag = '<script type="module" src="../shared/supabase-auth-bridge.js"></script>';
  assert.ok(mobile.includes(authTag));
  assert.ok(desktop.includes(authTag));
});

test('Supabase SDK is dynamically imported so cached offline auth can boot without CDN', async () => {
  const [client, auth] = await Promise.all([
    read(new URL('./supabase-client.js', import.meta.url)),
    read(new URL('./supabase-auth.js', import.meta.url))
  ]);
  assert.match(client, /import\(SUPABASE_SDK_URL\)/);
  assert.doesNotMatch(client, /from ['"]https:\/\//);
  assert.match(auth, /if \(!online\)/);
  assert.match(auth, /return Object\.freeze\(\{ \.\.\.cached, offline: true \}\)/);
});

test('both app caches include all Supabase auth modules and pinned SDK', async () => {
  const [mobileSw, desktopSw] = await Promise.all([read(mobileSwPath), read(desktopSwPath)]);
  for (const asset of ['supabase-config.js', 'supabase-client.js', 'supabase-auth.js', 'supabase-auth-bridge.js']) {
    assert.ok(mobileSw.includes(asset), 'mobile cache missing ' + asset);
    assert.ok(desktopSw.includes(asset), 'desktop cache missing ' + asset);
  }
  assert.match(mobileSw, /@supabase\/supabase-js@2\.120\.0/);
  assert.match(desktopSw, /@supabase\/supabase-js@2\.120\.0/);
});


test('mobile auth screen does not claim cloud data sync is already active', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /همگام‌سازی اطلاعات در مرحله اتصال لایه داده فعال می‌شود/);
  assert.doesNotMatch(mobile, /اطلاعات فروشگاه مشترک باشد/);
});


test('offline caches include the canonical sync queue, engine and local mirror', async () => {
  const [mobileSw, desktopSw] = await Promise.all([read(mobileSwPath), read(desktopSwPath)]);
  for (const asset of ['sync-queue.js', 'supabase-sync.js', 'offline-repository.js']) {
    assert.ok(mobileSw.includes(asset), 'mobile cache missing ' + asset);
    assert.ok(desktopSw.includes(asset), 'desktop cache missing ' + asset);
  }
});


test('desktop preview uses the same Supabase sign-in and sign-up gate', async () => {
  const [desktop, auth] = await Promise.all([
    read(desktopPath),
    read(fileURLToPath(new URL('../desktop/auth.js', import.meta.url)))
  ]);
  assert.match(desktop, /id="desktopAuthGate"/);
  assert.match(desktop, /id="desktopShell" hidden/);
  assert.ok(desktop.includes('<script type="module" src="./auth.js"></script>'));
  assert.match(auth, /Auth\.signInWithEmail/);
  assert.match(auth, /Auth\.signUpWithEmail/);
  assert.match(auth, /globalThis\.lockDesktopAuth = lockAuth/);
  assert.match(desktop, /اطلاعات فروشگاه شما به‌صورت امن همگام‌سازی می‌شود/);
  assert.doesNotMatch(desktop, /همگام‌سازی اطلاعات حسابداری هنوز فعال نشده است/);
});

test('all inline desktop scripts remain syntactically valid', async () => {
  const desktop = await read(desktopPath);
  const scripts = [...desktop.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const inlineScripts = scripts.filter(match => !/\bsrc=/i.test(match[1]) && match[2].trim());
  assert.ok(inlineScripts.length >= 2);
  for (const script of inlineScripts) {
    assert.doesNotThrow(() => new vm.Script(script[2]));
  }
});


test('mobile product create, update and archive queue through the shared cloud service', async () => {
  const mobile = await read(mobilePath);
  const bridge = await read(new URL('./core-bridge.js', import.meta.url).pathname);
  assert.match(mobile, /core\.upsertLegacyProduct\(context, data\)/);
  assert.match(mobile, /core\.archiveProduct\(context, cloud\.productId\)/);
  assert.match(mobile, /syncProductsFromCloud/);
  assert.match(bridge, /async function syncNow/);
  assert.match(bridge, /getSupabaseClient/);
});


test('desktop shell loads the operational desktop controller on the shared core', async () => {
  const desktop = await read(desktopPath);
  const controllerPath = fileURLToPath(new URL('../desktop/app.js', import.meta.url));
  const controller = await read(controllerPath);
  assert.ok(desktop.includes('<script type="module" src="app.js"></script>'));
  assert.match(controller, /core\(\)\.listProducts\(context\(\)\)/);
  assert.match(controller, /core\(\)\.createProduct\(context\(\)\s*,/);
  assert.match(controller, /core\(\)\.archiveProduct\(context\(\)\s*,/);
  assert.match(controller, /core\(\)\.loadSalesGrossProfitReport\(context\(\)\s*,/);
  assert.match(controller, /desktopSetPage/);
});


test('desktop app caches its live controller and keeps purchase cost values hidden', async () => {
  const controllerPath = fileURLToPath(new URL('../desktop/app.js', import.meta.url));
  const controller = await read(controllerPath);
  const desktopSw = await read(desktopSwPath);
  assert.ok(desktopSw.includes('./app.js'));
  assert.match(controller, /textContent = 'محافظت‌شده'/);
  assert.match(controller, /اطلاعات بهای خرید و ارزش موجودی در این صفحه نمایش داده نمی‌شود/);
  assert.match(controller, /<strong>محافظت‌شده<\/strong>/);
});


test('desktop supplier and store expense screens use the shared append-only services', async () => {
  const desktop = await read(desktopPath);
  const controllerPath = fileURLToPath(new URL('../desktop/app.js', import.meta.url));
  const controller = await read(controllerPath);
  assert.ok(desktop.includes("setPage('هزینه‌های فروشگاه',this)"));
  assert.match(controller, /core\(\)\.listSuppliers\(context\(\)\)/);
  assert.match(controller, /core\(\)\.saveSupplier\(context\(\)/);
  assert.match(controller, /core\(\)\.archiveSupplier\(context\(\)/);
  assert.match(controller, /core\(\)\.listStoreExpenses\(context\(\)\)/);
  assert.match(controller, /core\(\)\.saveStoreExpense\(context\(\)/);
  assert.match(controller, /core\(\)\.recordIndependentPayment\(context\(\)/);
  assert.match(controller, /core\(\)\.archiveStoreExpense\(context\(\)/);
});


test('mobile suppliers and store expenses use shared offline services without turning expense method into payment', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /core\.saveSupplier\(context/);
  assert.match(mobile, /core\.archiveSupplier\(context/);
  assert.match(mobile, /core\.saveStoreExpense\(context/);
  assert.match(mobile, /core\.archiveStoreExpense\(context/);
  assert.match(mobile, /async function syncOperationsFromCloud/);
  assert.match(mobile, /صرفاً یادداشت؛ سند پرداخت واقعی جدا ثبت می‌شود/);
  assert.match(mobile, /سابقه فاکتور دارد؛ برای حفظ سوابق/);
});


test('desktop staff screen separates payroll obligations, actual payments and personal expenses', async () => {
  const controllerPath = fileURLToPath(new URL('../desktop/app.js', import.meta.url));
  const controller = await read(controllerPath);
  assert.match(controller, /core\(\)\.listStaff\(context\(\)\)/);
  assert.match(controller, /core\(\)\.loadStaffPositionReport\(context\(\)\)/);
  assert.match(controller, /core\(\)\.recordStaffTransaction\(context\(\)/);
  assert.match(controller, /core\(\)\.recordIndependentPayment\(context\(\),input\)/);
  assert.match(controller, /core\(\)\.recordStaffPersonalExpense\(context\(\)/);
  assert.match(controller, /pending_cheques_toman/);
  assert.match(controller, /هزینه شخصی/);
});


test('mobile staff screen uses shared payroll and separate actual payment commands', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /core\.listStaff\(context\)/);
  assert.match(mobile, /core\.loadStaffPositionReport\(context\)/);
  assert.match(mobile, /core\.recordStaffTransaction\(context/);
  assert.match(mobile, /core\.recordIndependentPayment\(context/);
  assert.match(mobile, /core\.recordStaffPersonalExpense\(context/);
  assert.match(mobile, /سوابق قدیمی محلی/);
  assert.match(mobile, /هزینه شخصی ثبت شد؛ این مورد در حسابداری مغازه یا حقوق اثر ندارد/);
});


test('mobile operations mirror only prunes after a completed network sync', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /return syncCompleted/);
  assert.ok(mobile.includes('syncProductsFromCloud({ skipNetworkSync = false, allowPrune = false } = {})'));
  assert.ok(mobile.includes('syncOperationsFromCloud({skipNetworkSync=false,allowPrune=false}={})'));
  assert.ok(mobile.includes('let syncCompleted = allowPrune;'));
  assert.ok(mobile.includes('let syncCompleted=allowPrune;'));
  assert.ok(mobile.includes('syncOperationsFromCloud({skipNetworkSync:completed,allowPrune:completed})'));
  assert.match(mobile, /const completed = await syncProductsFromCloud\(\)/);
});


test('shared core exposes atomic invoice draft and payment posting services', async () => {
  const bridge = await read(fileURLToPath(new URL('./core-bridge.js', import.meta.url)));
  const servicePath = fileURLToPath(new URL('./invoice-service.js', import.meta.url));
  const service = await read(servicePath);
  assert.ok(bridge.includes("import * as InvoiceService from './invoice-service.js'"));
  assert.ok(bridge.includes('...InvoiceService'));
  assert.match(service, /saveLocalEntityBatch/);
  assert.match(service, /recordInvoicePayment/);
  assert.match(service, /post_invoice/);
  assert.match(service, /sale_cheque_not_allowed/);
});


test('mobile sale posting uses current weighted-average cost and shared invoice draft service', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /async function syncLegacyInvoiceToCloud/);
  assert.match(mobile, /core\.createInvoiceDraft\(context/);
  assert.match(mobile, /core\.recordInvoicePayment\(context/);
  assert.match(mobile, /core\.postInvoiceDraft\(context/);
  assert.match(mobile, /core\.getProductInventory\(globalThis\.HesabManContext,product\.cloudId\)/);
  assert.match(mobile, /state\.averageCost/);
  assert.match(mobile, /موجودی .* کافی نیست/);
});


test('mobile retries queued invoice drafts automatically only from manager devices', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /async function syncPendingInvoicesToCloud/);
  assert.match(mobile, /core\.listLocalInvoices\(context\)/);
  assert.match(mobile, /!\['owner','admin','manager'\]\.includes\(context\.role\)/);
  assert.match(mobile, /core\.postInvoiceDraft\(context,invoice\.id\)/);
});


test('desktop manager login and reconnect retry queued invoice drafts', async () => {
  const controllerPath = fileURLToPath(new URL('../desktop/app.js', import.meta.url));
  const controller = await read(controllerPath);
  assert.match(controller, /async function syncPendingDesktopInvoices/);
  assert.match(controller, /core\(\)\.listLocalInvoices\(context\(\)\)/);
  assert.match(controller, /core\(\)\.postInvoiceDraft\(context\(\),invoice\.id\)/);
});


test('shared invoice service keeps header discounts separate from line discounts and supports returns', async () => {
  const servicePath = fileURLToPath(new URL('./invoice-service.js', import.meta.url));
  const service = await read(servicePath);
  assert.match(service, /calculation\.invoiceDiscount/);
  assert.match(service, /netBeforeInvoiceDiscount/);
  assert.match(service, /sale_return/);
  assert.match(service, /purchase_return/);
  assert.match(service, /original_invoice_id/);
});


test('desktop invoice forms provide separate register and print actions with purchase PIN protection', async () => {
  const controllerPath = fileURLToPath(new URL('../desktop/app.js', import.meta.url));
  const controller = await read(controllerPath);
  assert.match(controller, /async function renderDesktopInvoicePage/);
  assert.match(controller, /async function saveDesktopInvoice/);
  assert.match(controller, /function printDesktopInvoice/);
  assert.match(controller, /ثبت فاکتور/);
  assert.match(controller, /ثبت و چاپ فاکتور/);
  assert.match(controller, /hesab-man-privacy-pin-v2-hash/);
  assert.match(controller, /PBKDF2/);
  assert.match(controller, /desktopPurchasePricesUnlocked/);
  assert.match(controller, /value="cheque"/);
});


test('desktop return screens use original invoice snapshots and separate refund events', async () => {
  const controllerPath = fileURLToPath(new URL('../desktop/app.js', import.meta.url));
  const controller = await read(controllerPath);
  assert.match(controller, /async function renderDesktopReturnPage/);
  assert.match(controller, /async function loadDesktopReturnOriginal/);
  assert.match(controller, /core\(\)\.calculateReturn/);
  assert.match(controller, /original_invoice_id/);
  assert.match(controller, /ثبت و چاپ فاکتور/);
  assert.match(controller, /بازپرداخت یا دریافت وجه، سند جداگانه است/);
});


test('mobile background invoice posting refreshes legacy stock after server stock movements', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /if\(postedAny\)await syncProductsFromCloud\(\{skipNetworkSync:true\}\)/);
});


test('shared bridge exports cloud invoice mirror mapper', async () => {
  const bridge = await read(fileURLToPath(new URL('./core-bridge.js', import.meta.url)));
  assert.match(bridge, /import \* as LegacyInvoiceMirror from '.\/legacy-invoice-mirror.js'/);
  assert.match(bridge, /\.\.\.LegacyInvoiceMirror/);
});


test('mobile mirrors cloud invoice, payment and check history into legacy invoice views', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /async function syncInvoicesFromCloud/);
  assert.match(mobile, /core\.mapCloudInvoiceToLegacy/);
  assert.match(mobile, /entityTable:'payment_allocations'/);
  assert.match(mobile, /entityTable:'checks'/);
  assert.match(mobile, /localOriginalInvoiceId:originalLocalId/);
  assert.match(mobile, /paymentDocuments=await getAll\('paymentDocuments'\)/);
});

test('mobile cloud return snapshot maps each original line using its matching index', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /items:orderedOriginalItems\.map\(\(item,index\)=>\(\{/);
  assert.match(mobile, /quantity:original\.items\[index\]\.qty/);
  assert.match(mobile, /finalAmount:original\.items\[index\]\.finalAmount/);
});

test('product categories use the revisioned offline sync path and are shared by both interfaces', async () => {
  const service=await read(fileURLToPath(new URL('./product-service.js',import.meta.url)));
  const repository=await read(fileURLToPath(new URL('./offline-repository.js',import.meta.url)));
  const transport=await read(fileURLToPath(new URL('./supabase-sync.js',import.meta.url)));
  const mobile=await read(mobilePath);
  const desktop=await read(fileURLToPath(new URL('../desktop/app.js',import.meta.url)));
  assert.match(repository,/\['product_categories', 'products'/);
  assert.match(transport,/'product_categories'/);
  assert.match(service,/export async function listProductCategories/);
  assert.match(service,/export async function ensureProductCategory/);
  assert.match(service,/export async function renameProductCategoryByName/);
  assert.match(service,/export async function archiveProductCategoryByName/);
  assert.match(service,/category_id: normalizeCategoryId/);
  assert.match(mobile,/core\.renameProductCategoryByName\(context,oldName,name\)/);
  assert.match(mobile,/core\.archiveProductCategoryByName\(context,name\)/);
  assert.match(desktop,/categoryName: document\.getElementById\('desktopLiveCategory'\)/);
});

test('desktop exposes payment history and manager-protected check status screens', async () => {
  const controller = await read(fileURLToPath(new URL('../desktop/app.js', import.meta.url)));
  assert.match(controller, /async function renderDesktopPaymentsPage/);
  assert.match(controller, /checkByPayment=new Map\(checks\.map/);
  assert.match(controller, /checkStates=\{pending:'در انتظار وصول',cleared:'وصول‌شده'/);
  assert.match(controller, /async function renderDesktopChecksPage/);
  assert.match(controller, /core\(\)\.listChecks\(context\(\)\)/);
  assert.match(controller, /core\(\)\.transitionCheckStatus\(context\(\)/);
  assert.match(controller, /if \(name === 'اسناد پرداختی'\)/);
  assert.match(controller, /if \(name === 'چک‌ها'\)/);
  assert.doesNotMatch(controller, /if\(!navigator\.onLine\)return notice/);
  assert.match(controller, /result\?\.queued/);
});

test('mobile reports expose the check register and keep the balance tab reachable', async () => {
  const mobile = await read(mobilePath);
  assert.match(mobile, /id="reportTab-checks"/);
  assert.match(mobile, /id="reportChecksPanel"/);
  assert.match(mobile, /async function renderCheckRegister/);
  assert.match(mobile, /async function transitionMobileCheck/);
  assert.match(mobile, /balance:'reportBalancePanel'/);
  assert.match(mobile, /balance:'reportTab-balance'/);
});
