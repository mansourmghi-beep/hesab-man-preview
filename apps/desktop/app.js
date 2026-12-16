/**
 * First operational desktop workspace.
 * Uses the same offline-first core and authenticated Supabase context as mobile.
 */
let desktopLiveProducts = [];
let desktopLiveSelection = null;
let desktopLiveBusy = false;
let desktopLivePage = 'نمای کلی';

function core() { return globalThis.HesabManCore || null; }
function context() { return globalThis.HesabManContext || null; }
function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function(ch) {
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch];
  });
}
function money(value) { return Number(value || 0).toLocaleString('fa-IR'); }
function notice(message) { window.alert(message); }

function prepareDesktopWorkspace() {
  const main = document.querySelector('.main');
  if (!main) return;
  const topbar = main.querySelector('.topbar');
  Array.from(main.children).forEach(function(child) {
    if (child !== topbar) child.remove();
  });
  let host = document.getElementById('desktopPageContent');
  if (!host) {
    host = document.createElement('div');
    host.id = 'desktopPageContent';
    main.appendChild(host);
  }
  if (!document.getElementById('desktopLiveStyles')) {
    const style = document.createElement('style');
    style.id = 'desktopLiveStyles';
    style.textContent = [
      '.desktop-toolbar{display:flex;gap:10px;align-items:center;margin:14px 0 18px}',
      '.desktop-toolbar input{flex:1;min-width:120px;padding:11px 13px;border:1px solid var(--line);border-radius:10px;background:#fff;font:inherit}',
      '.desktop-form{display:grid;grid-template-columns:1fr 1fr;gap:12px}',
      '.desktop-field{display:flex;flex-direction:column;gap:6px}',
      '.desktop-field.full{grid-column:1/-1}',
      '.desktop-field label{font-size:12px;color:var(--muted);font-weight:700}',
      '.desktop-field input,.desktop-field textarea{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:9px;font:inherit;background:#fff}',
      '.desktop-muted{font-size:11px;color:var(--muted);line-height:1.9}',
      '.desktop-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:16px}',
      '.desktop-empty{grid-column:1/-1;padding:28px;text-align:center;background:#fff;border:1px dashed var(--line);border-radius:14px;color:var(--muted)}',
      '.desktop-report-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-top:16px}',
      '@media(max-width:850px){.desktop-form{grid-template-columns:1fr}.desktop-report-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}'
    ].join('');
    document.head.appendChild(style);
  }
}

function desktopSetPage(name, element) {
  desktopLivePage = name;
  const title = document.getElementById('pageTitle');
  if (title) title.textContent = name;
  document.querySelectorAll('.navitem,.subitem').forEach(function(item) {
    item.classList.remove('active','selected');
  });
  if (element) element.classList.add(element.classList.contains('subitem') ? 'selected' : 'active');
  renderDesktopLivePage(name);
}

async function renderDesktopLivePage(name) {
  prepareDesktopWorkspace();
  const host = document.getElementById('desktopPageContent');
  if (!host) return;
  if (!core() || !context()) {
    host.innerHTML = '<section class="panel"><h3>در حال آماده‌سازی حسابداری...</h3><p class="desktop-muted">پس از ورود، اطلاعات از فضای امن محلی و حساب مشترک بارگذاری می‌شود.</p></section>';
    return;
  }
  if (name === 'نمای کلی' || name === 'موجودی انبار' || name === 'گردش کالا') {
    host.innerHTML = [
      '<div class="desktop-toolbar"><input id="desktopLiveSearch" placeholder="جستجوی نام، دسته، کد یا بارکد کالا...">',
      '<button class="btn primary" type="button" id="desktopAddProduct">＋ افزودن کالای جدید</button></div>',
      '<div class="stats">',
      '<div class="stat"><span class="label">تعداد کالاها</span><strong id="desktopLiveProductCount">—</strong><small>کالاهای فعال</small></div>',
      '<div class="stat"><span class="label">موجودی کل</span><strong id="desktopLiveStockCount">—</strong><small>جمع مقدار موجودی</small></div>',
      '<div class="stat"><span class="label">ارزش موجودی</span><strong id="desktopLiveInventoryValue">—</strong><small>تومان · بهای تمام‌شده</small></div>',
      '<div class="stat"><span class="label">نیازمند بررسی</span><strong id="desktopLiveWarnings">—</strong><small>موجودی منفی یا بهای نامشخص</small></div>',
      '</div>',
      '<div class="section-head"><h3>کالاهای انبار</h3><span>برای عملیات هر کالا، کارت آن را انتخاب کنید</span></div>',
      '<div class="products" id="desktopLiveProducts"><div class="panel">در حال بارگذاری...</div></div>',
      '<p class="desktop-muted" id="desktopLiveSyncStatus">تغییرات ابتدا در دستگاه ذخیره و سپس همگام می‌شوند.</p>'
    ].join('');
    document.getElementById('desktopLiveSearch').addEventListener('input', renderDesktopLiveProducts);
    document.getElementById('desktopAddProduct').addEventListener('click', function() { openDesktopLiveProductEditor(); });
    await renderDesktopLiveProducts();
    return;
  }
  if (name === 'گزارش فروش') {
    host.innerHTML = '<section class="panel"><h3>گزارش سود فروش</h3><p class="desktop-muted">فقط فاکتورهای فروش تسویه‌شده در سود قطعی محاسبه می‌شوند.</p><div class="desktop-toolbar"><input id="desktopLiveReportFrom" placeholder="از تاریخ شمسی · ۱۴۰۵/۰۱/۰۱"><input id="desktopLiveReportTo" placeholder="تا تاریخ شمسی · ۱۴۰۵/۱۲/۲۹"><button class="btn primary" id="desktopLiveReportRun">دریافت گزارش</button></div><div id="desktopLiveReportResult"></div></section>';
    document.getElementById('desktopLiveReportRun').addEventListener('click', loadDesktopLiveSalesReport);
    return;
  }
  const descriptions = {
    'فاکتور خرید':'اتصال فرم خرید، ورود کالا و پرداخت‌های خرید در مرحله بعد انجام می‌شود.',
    'فاکتور فروش':'اتصال فرم فروش، دریافت وجه و کنترل تسویه در مرحله بعد انجام می‌شود.',
    'برگشت از خرید':'برگشت خرید با اتصال به فاکتور اصلی و بهای خرید تاریخی متصل خواهد شد.',
    'برگشت از فروش':'برگشت فروش با کنترل مقدار برگشتی و بهای تمام‌شده تاریخی متصل خواهد شد.',
    'طرف‌حساب‌ها':'مدیریت تأمین‌کنندگان و دفتر مانده آن‌ها در مرحله بعد متصل می‌شود.',
    'اسناد پرداختی':'دفتر اسناد واقعی پرداخت و دریافت در مرحله بعد متصل می‌شود.',
    'چک‌ها':'ثبت و پیگیری چک‌ها با وضعیت وصول در مرحله بعد متصل می‌شود.',
    'گزارش خرید':'گزارش خرید و مانده تأمین‌کنندگان در مرحله بعد متصل می‌شود.',
    'فروشنده‌ها':'مدیریت کارکنان، تعهد حقوق و پرداخت واقعی در مرحله بعد متصل می‌شود.',
    'پشتیبان‌گیری':'پشتیبان‌گیری و بازیابی اتمیک پس از اتصال صفحات اصلی فعال می‌شود.',
    'تنظیمات':'تنظیمات فروشگاه و تنظیمات محرمانه محلی در مرحله بعد تکمیل می‌شود.'
  };
  host.innerHTML = '<section class="panel"><h3>' + esc(name) + '</h3><p class="desktop-muted">' + esc(descriptions[name] || 'این بخش در حال آماده‌سازی است.') + '</p></section>';
}

async function renderDesktopLiveProducts() {
  const host = document.getElementById('desktopLiveProducts');
  if (!host || !core() || !context()) return;
  try {
    desktopLiveProducts = await core().listProducts(context());
    const query = (document.getElementById('desktopLiveSearch').value || '').trim().toLocaleLowerCase('fa');
    const filtered = desktopLiveProducts.filter(function(product) {
      return !query || [product.name,product.categoryName,product.sku,product.barcode].some(function(value) {
        return String(value || '').toLocaleLowerCase('fa').includes(query);
      });
    });
    const quantity = desktopLiveProducts.reduce(function(sum, product) { return sum + Number(product.stock || 0); }, 0);
    const value = desktopLiveProducts.reduce(function(sum, product) { return sum + (product.inventoryValue == null ? 0 : Number(product.inventoryValue)); }, 0);
    const warnings = desktopLiveProducts.filter(function(product) { return Number(product.stock) < 0 || (product.inventoryValue == null && Number(product.stock) !== 0); }).length;
    document.getElementById('desktopLiveProductCount').textContent = desktopLiveProducts.length.toLocaleString('fa-IR');
    document.getElementById('desktopLiveStockCount').textContent = quantity.toLocaleString('fa-IR');
    document.getElementById('desktopLiveInventoryValue').textContent = money(value);
    document.getElementById('desktopLiveWarnings').textContent = warnings.toLocaleString('fa-IR');
    host.innerHTML = filtered.length ? filtered.map(function(product) {
      return '<div class="product" role="button" tabindex="0" data-product-id="' + esc(product.id) + '"><div class="photo">📦</div><b>' + esc(product.name) + ' <span class="stock">' + money(product.stock) + ' ' + esc(product.unit_name || 'عدد') + '</span></b><small>' + esc(product.categoryName || 'بدون دسته‌بندی') + '</small><div class="price">' + money(product.sale_price_toman) + ' تومان</div></div>';
    }).join('') : '<div class="desktop-empty">کالایی ثبت نشده است. برای شروع، «افزودن کالای جدید» را انتخاب کنید.</div>';
    host.querySelectorAll('[data-product-id]').forEach(function(card) {
      const open = function() { openDesktopLiveProduct(card.getAttribute('data-product-id')); };
      card.addEventListener('click', open);
      card.addEventListener('keydown', function(event) { if (event.key === 'Enter' || event.key === ' ') open(); });
    });
    const syncStatus = document.getElementById('desktopLiveSyncStatus');
    if (syncStatus) syncStatus.textContent = navigator.onLine ? 'موجودی از دفتر مشترک خوانده شد؛ عملیات جدید در صف امن همگام‌سازی ثبت می‌شود.' : 'آفلاین هستید؛ تغییرات محلی در صف باقی می‌مانند تا اتصال برقرار شود.';
  } catch (error) {
    host.innerHTML = '<div class="desktop-empty">بارگذاری موجودی انجام نشد: ' + esc(error.message) + '</div>';
  }
}

function openDesktopLiveProduct(productId) {
  desktopLiveSelection = desktopLiveProducts.find(function(product) { return product.id === productId; }) || null;
  if (!desktopLiveSelection) return;
  const product = desktopLiveSelection;
  document.getElementById('pName').textContent = product.name;
  document.getElementById('pEmoji').textContent = '📦';
  document.getElementById('pPrice').textContent = money(product.sale_price_toman) + ' تومان';
  document.getElementById('pMeta').textContent = (product.categoryName || 'بدون دسته‌بندی') + ' · موجودی: ' + money(product.stock) + ' ' + (product.unit_name || 'عدد');
  document.getElementById('overlay').classList.add('show');
}

async function viewDesktopLiveProductDetails() {
  if (!desktopLiveSelection) return;
  try {
    const state = await core().getProductInventory(context(), desktopLiveSelection.id);
    notice('نام کالا: ' + desktopLiveSelection.name + '\nموجودی: ' + money(state.quantity) + '\nارزش موجودی: ' + money(state.inventoryValue) + ' تومان\nمیانگین بهای خرید: ' + money(state.averageCost) + ' تومان\nتعداد گردش ثبت‌شده: ' + state.movementCount);
  } catch (error) { notice('نمایش گردش کالا انجام نشد: ' + error.message); }
}

function openDesktopLiveProductEditor(productId) {
  const product = productId ? desktopLiveProducts.find(function(item) { return item.id === productId; }) : null;
  let overlay = document.getElementById('desktopLiveProductEditor');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'desktopLiveProductEditor';
    overlay.className = 'overlay';
    overlay.innerHTML = '<div class="dialog" style="width:min(650px,100%);max-height:90vh;overflow:auto"><div class="dialog-head"><h3 id="desktopLiveEditorTitle"></h3><button class="close" id="desktopLiveEditorClose">✕</button></div><div id="desktopLiveEditorBody"></div></div>';
    overlay.addEventListener('click', function(event) { if (event.target === overlay) closeDesktopLiveProductEditor(); });
    document.body.appendChild(overlay);
    document.getElementById('desktopLiveEditorClose').addEventListener('click', closeDesktopLiveProductEditor);
  }
  document.getElementById('desktopLiveEditorTitle').textContent = product ? 'ویرایش کالا' : 'افزودن کالای جدید';
  document.getElementById('desktopLiveEditorBody').innerHTML = [
    '<div class="desktop-form">',
    '<div class="desktop-field full"><label>نام کالا</label><input id="desktopLiveName" maxlength="250" value="' + esc(product ? product.name : '') + '"></div>',
    '<div class="desktop-field"><label>دسته‌بندی</label><input id="desktopLiveCategory" maxlength="120" value="' + esc(product ? product.categoryName : '') + '"></div>',
    '<div class="desktop-field"><label>واحد</label><input id="desktopLiveUnit" maxlength="50" value="' + esc(product ? product.unit_name : 'عدد') + '"></div>',
    '<div class="desktop-field"><label>کد کالا</label><input id="desktopLiveSku" value="' + esc(product ? product.sku : '') + '"></div>',
    '<div class="desktop-field"><label>بارکد</label><input id="desktopLiveBarcode" inputmode="numeric" value="' + esc(product ? product.barcode : '') + '"></div>',
    '<div class="desktop-field"><label>قیمت فروش (تومان)</label><input id="desktopLiveSalePrice" inputmode="numeric" value="' + esc(product ? product.sale_price_toman : '') + '"></div>',
    '<div class="desktop-field"><label>قیمت خرید (مخفی؛ برای تغییر وارد کنید)</label><input id="desktopLiveBuyPrice" type="password" inputmode="numeric" placeholder="••••••"></div>',
    product ? '<div class="desktop-field"><label>موجودی فعلی</label><input value="' + money(product.stock) + ' ' + esc(product.unit_name || 'عدد') + '" readonly><span class="desktop-muted">اصلاح موجودی فقط از مسیر گردش انبار ثبت می‌شود.</span></div>' : '<div class="desktop-field"><label>موجودی افتتاحیه</label><input id="desktopLiveInitialStock" inputmode="decimal" value="0"></div>',
    '<div class="desktop-field full"><label>توضیحات</label><textarea id="desktopLiveDescription" rows="3">' + esc(product ? product.description : '') + '</textarea></div>',
    '</div>',
    '<div class="desktop-actions"><button class="btn primary" id="desktopLiveSaveProduct">ذخیره کالا</button>',
    product ? '<button class="btn" id="desktopLiveArchiveProduct">بایگانی کالا</button>' : '',
    '<button class="btn" id="desktopLiveCancelProduct">انصراف</button></div>'
  ].join('');
  document.getElementById('desktopLiveSaveProduct').addEventListener('click', function() { saveDesktopLiveProduct(product ? product.id : null); });
  document.getElementById('desktopLiveCancelProduct').addEventListener('click', closeDesktopLiveProductEditor);
  if (product) document.getElementById('desktopLiveArchiveProduct').addEventListener('click', function() { archiveDesktopLiveProduct(product.id); });
  overlay.classList.add('show');
}

function closeDesktopLiveProductEditor() {
  const overlay = document.getElementById('desktopLiveProductEditor');
  if (overlay) overlay.classList.remove('show');
}

async function saveDesktopLiveProduct(productId) {
  if (desktopLiveBusy) return;
  const name = document.getElementById('desktopLiveName').value.trim();
  const salePrice = document.getElementById('desktopLiveSalePrice').value.trim();
  const buyPrice = document.getElementById('desktopLiveBuyPrice').value.trim();
  const initialStock = document.getElementById('desktopLiveInitialStock') ? document.getElementById('desktopLiveInitialStock').value.trim() : '0';
  if (!name || !salePrice) return notice('نام کالا و قیمت فروش را وارد کنید.');
  if (!productId && Number(initialStock) > 0 && !buyPrice) return notice('برای موجودی افتتاحیه، بهای خرید را وارد کنید تا ارزش انبار دقیق باشد.');
  const fields = {
    name: name,
    sku: document.getElementById('desktopLiveSku').value.trim() || null,
    barcode: document.getElementById('desktopLiveBarcode').value.trim() || null,
    description: document.getElementById('desktopLiveDescription').value.trim() || null,
    unitName: document.getElementById('desktopLiveUnit').value.trim() || 'عدد',
    salePriceToman: salePrice
  };
  if (buyPrice) fields.purchasePriceToman = buyPrice;
  desktopLiveBusy = true;
  try {
    if (productId) {
      const product = desktopLiveProducts.find(function(item) { return item.id === productId; });
      await core().updateProduct(context(), productId, fields, {
        localMetadata: { legacyId: product ? product.legacyId : null, categoryName: document.getElementById('desktopLiveCategory').value.trim() || null }
      });
    } else {
      await core().createProduct(context(), fields, {
        initialStock: initialStock,
        openingUnitCostToman: buyPrice || 0,
        localMetadata: { categoryName: document.getElementById('desktopLiveCategory').value.trim() || null }
      });
    }
    let synced = false;
    if (navigator.onLine) {
      try { await core().syncNow(context()); synced = true; }
      catch (error) { console.warn('Desktop sync deferred; local queue preserved', error); }
    }
    closeDesktopLiveProductEditor();
    closeProduct();
    await renderDesktopLiveProducts();
    notice(synced ? 'کالا ذخیره و همگام‌سازی شد.' : 'کالا روی این دستگاه ذخیره شد و برای همگام‌سازی در صف قرار گرفت.');
  } catch (error) { notice('ذخیره کالا انجام نشد: ' + error.message); }
  finally { desktopLiveBusy = false; }
}

async function archiveDesktopLiveProduct(productId) {
  if (!window.confirm('کالا بایگانی شود؟ سوابق فاکتور و گردش انبار حذف نمی‌شوند.')) return;
  try {
    await core().archiveProduct(context(), productId);
    if (navigator.onLine) {
      try { await core().syncNow(context()); } catch (error) { console.warn('Archive sync deferred', error); }
    }
    closeDesktopLiveProductEditor();
    closeProduct();
    await renderDesktopLiveProducts();
  } catch (error) { notice('بایگانی کالا انجام نشد: ' + error.message); }
}

async function loadDesktopLiveSalesReport() {
  const from = document.getElementById('desktopLiveReportFrom').value.trim();
  const to = document.getElementById('desktopLiveReportTo').value.trim();
  const result = document.getElementById('desktopLiveReportResult');
  try {
    const rows = await core().loadSalesGrossProfitReport(context(), from, to);
    const report = rows[0] || {};
    result.innerHTML = '<div class="desktop-report-grid">' +
      '<div class="stat"><span class="label">فروش تسویه‌شده</span><strong>' + money(report.sales_total_toman) + '</strong></div>' +
      '<div class="stat"><span class="label">برگشت فروش</span><strong>' + money(report.sales_returns_total_toman) + '</strong></div>' +
      '<div class="stat"><span class="label">سود ناخالص قطعی</span><strong>' + (report.gross_profit_toman == null ? 'نامشخص' : money(report.gross_profit_toman)) + '</strong></div>' +
      '<div class="stat"><span class="label">ردیف بدون بهای خرید</span><strong>' + money(report.missing_cost_sale_lines) + '</strong></div></div>';
  } catch (error) { result.textContent = 'گزارش دریافت نشد: ' + error.message; }
}

function desktopOpenProductEditorFromModal() {
  if (desktopLiveSelection) openDesktopLiveProductEditor(desktopLiveSelection.id);
}
function desktopAddProductToInvoice(kind) {
  if (!desktopLiveSelection) return;
  closeProduct();
  notice('کالا انتخاب شد. فرم فاکتور ' + (kind === 'sale' ? 'فروش' : 'خرید') + ' در مرحله بعدی اتصال داده می‌شود.');
}

function initializeDesktopLiveApp() {
  const originalSetPage = window.setPage;
  window.setPage = desktopSetPage;
  const actionButtons = document.querySelectorAll('#overlay .action');
  if (actionButtons[0]) actionButtons[0].onclick = viewDesktopLiveProductDetails;
  if (actionButtons[1]) actionButtons[1].onclick = desktopOpenProductEditorFromModal;
  if (actionButtons[2]) actionButtons[2].onclick = function() { desktopAddProductToInvoice('sale'); };
  if (actionButtons[3]) actionButtons[3].onclick = function() { desktopAddProductToInvoice('purchase'); };
  window.openProduct = openDesktopLiveProduct;
  window.viewDesktopProductDetails = viewDesktopLiveProductDetails;
  window.openProductEditorFromModal = desktopOpenProductEditorFromModal;
  window.addDesktopProductToInvoice = desktopAddProductToInvoice;
  if (typeof window.openDesktopShell === 'function') {
    const originalOpen = window.openDesktopShell;
    window.openDesktopShell = function(userContext) {
      originalOpen(userContext);
      renderDesktopLivePage(desktopLivePage);
    };
  }
  const originalClose = window.closeProduct;
  window.closeProduct = function() {
    if (typeof originalClose === 'function') originalClose();
    else document.getElementById('overlay').classList.remove('show');
  };
  document.addEventListener('hesabman:core-ready', function() {
    if (context()) renderDesktopLivePage(desktopLivePage);
  });
  document.addEventListener('online', function() {
    if (core() && context()) core().syncNow(context()).then(function() {
      if (desktopLivePage === 'موجودی انبار' || desktopLivePage === 'نمای کلی') renderDesktopLiveProducts();
    }).catch(function(error) { console.warn('Desktop sync will retry', error); });
  });
  if (context()) renderDesktopLivePage(desktopLivePage);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializeDesktopLiveApp, { once: true });
} else {
  initializeDesktopLiveApp();
}
