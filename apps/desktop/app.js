/**
 * First operational desktop workspace.
 * Uses the same offline-first core and authenticated Supabase context as mobile.
 */
let desktopLiveProducts = [];
let desktopLiveSelection = null;
let desktopLiveBusy = false;
let desktopLivePage = 'نمای کلی';
let desktopInvoiceCarts = { sale: [], purchase: [] };
let desktopInvoiceSuppliers = [];
let desktopReturnState = null;
let desktopPurchasePricesUnlocked = false;
let desktopInvoiceFormState = { sale: {}, purchase: {} };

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
      '.desktop-invoice-grid{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:14px}',
      '.desktop-invoice-panel{background:#fff;border:1px solid var(--line);border-radius:14px;padding:16px}',
      '.desktop-invoice-panel input,.desktop-invoice-panel select{width:100%;padding:9px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff}',
      '.desktop-invoice-panel table{width:100%;border-collapse:collapse}',
      '.desktop-invoice-panel th,.desktop-invoice-panel td{padding:9px 7px;border-bottom:1px solid var(--line);text-align:right}',
      '.desktop-invoice-summary{display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid var(--line)}',
      '#desktopPrintArea{display:none}',
      '@media(max-width:950px){.desktop-invoice-grid{grid-template-columns:1fr}}',
      '@media print{body *{visibility:hidden!important}#desktopPrintArea,#desktopPrintArea *{visibility:visible!important}#desktopPrintArea{display:block!important;position:absolute;inset:0;width:100%;background:#fff;padding:24px;color:#111;font-family:Vazirmatn,sans-serif}}',
      '@media(max-width:850px){.desktop-form{grid-template-columns:1fr}.desktop-report-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}',
      ':root{--ink:#172b3a;--muted:#718096;--line:#e6ebf0;--paper:#fff;--bg:#f4f7f8;--nav:#142f3c;--teal:#13877e;--teal2:#e8f5f2;--shadow:0 10px 28px rgba(22,48,62,.055)}',
      'body{background:#f3f6f7;color:var(--ink)}.app{background:#f3f6f7}.main{padding:28px 34px 52px;background:linear-gradient(180deg,#f7f9fa 0%,#f2f5f6 100%)}',
      '#desktopPageContent{width:min(100%,1120px);margin-inline:auto}.topbar{width:min(100%,1120px);margin-inline:auto}.main{padding:20px 28px 28px;overflow-y:auto;overflow-x:hidden}.desktop-toolbar{margin:10px 0 12px}.desktop-invoice-grid{width:min(100%,1000px);margin-inline:auto;grid-template-columns:minmax(0,1fr) 280px;gap:12px}.desktop-invoice-panel{padding:14px}.desktop-invoice-panel .section-head{margin:14px 0 9px}.desktop-invoice-summary{padding:6px 2px}.desktop-actions{margin-top:10px}.panel{padding:14px}.section-head{margin:16px 0 10px}.stats{margin-bottom:14px}.desktop-report-grid{margin-top:12px}@media(max-width:1100px){#desktopPageContent,.topbar{width:100%}.desktop-invoice-grid{width:100%;grid-template-columns:minmax(0,1fr) 260px}}@media(max-height:820px) and (min-width:721px){.main{padding-top:14px;padding-bottom:18px}.topbar{margin-bottom:10px}.desktop-toolbar{margin-top:7px;margin-bottom:9px}.desktop-invoice-panel{padding:12px}.desktop-invoice-panel .section-head{margin:10px 0 7px}.desktop-invoice-summary{padding:4px 2px}.desktop-actions{margin-top:7px}}',
      '.topbar{position:sticky;top:-28px;z-index:4;padding:12px 0 16px;margin:0 0 18px;background:rgba(247,249,250,.94);backdrop-filter:blur(12px);border-bottom:1px solid #e8edf0}.crumb strong{font-size:20px;letter-spacing:-.3px}.desktop-connection{font-size:11px;color:#52766f;background:#e8f5f1;border:1px solid #d6ebe4;border-radius:20px;padding:7px 11px}.desktop-connection.offline{color:#986b32;background:#fff5e5;border-color:#f1dfbd}',
      '.desktop-welcome{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:23px 26px;margin:0 0 22px;border-radius:18px;background:linear-gradient(115deg,#e7f3ef 0%,#f4f8f6 58%,#e9f1f3 100%);border:1px solid #dce9e5}.desktop-welcome h1{font-size:21px;margin:5px 0;color:#1c3942}.desktop-welcome p{margin:0;color:#71828a;font-size:12px}.desktop-eyebrow{font-size:9px;letter-spacing:1.6px;color:#32847b;font-weight:800}.desktop-welcome-mark{width:58px;height:58px;display:grid;place-items:center;border-radius:18px;background:linear-gradient(145deg,#2fa99b,#176d69);color:#fff;font-size:28px;font-weight:800;box-shadow:0 8px 18px #176d6928}',
      '.sidebar{background:linear-gradient(180deg,#173b49 0%,#102d3a 100%);padding:24px 16px}.brand{padding-bottom:25px}.logo{box-shadow:0 7px 16px #0b222d55}.nav-label{padding-top:24px;font-size:10px;letter-spacing:.7px}.navitem{padding:12px 13px;border-radius:11px;font-size:12px;transition:background .16s,transform .16s}.navitem:hover{transform:translateX(-2px)}.navitem.active{background:#ffffff1d;box-shadow:inset -3px 0 #72d0bf}.subitem{padding-top:9px;padding-bottom:9px;border-radius:9px}.side-foot{margin-top:34px}',
      '.stats{gap:14px}.stat{border-radius:15px;padding:18px 19px;box-shadow:0 5px 18px rgba(20,47,60,.035);transition:transform .16s,box-shadow .16s}.stat:hover{transform:translateY(-2px);box-shadow:var(--shadow)}.stat strong{font-size:22px;letter-spacing:-.4px}.section-head{margin:27px 0 14px}.section-head h3{font-size:15px;font-weight:800}',
      '.desktop-toolbar{gap:12px;margin:16px 0 20px}.desktop-toolbar input,.desktop-field input,.desktop-field textarea,.desktop-invoice-panel input,.desktop-invoice-panel select{border-color:#dfe7eb;border-radius:10px;background:#fff;transition:border-color .15s,box-shadow .15s}.desktop-toolbar input:focus,.desktop-field input:focus,.desktop-field textarea:focus,.desktop-invoice-panel input:focus,.desktop-invoice-panel select:focus{outline:0;border-color:#72b9ad;box-shadow:0 0 0 3px #13877e16}',
      '.btn{border-radius:10px;padding:10px 16px;transition:transform .15s,box-shadow .15s,background .15s}.btn:hover{transform:translateY(-1px);box-shadow:0 5px 12px #183f4b12}.btn.primary{background:linear-gradient(135deg,#168f83,#11776f);border-color:#11776f}.btn.soft{background:#e8f5f2;border-color:#d7ebe6}',
      '.products{gap:15px}.product{border-radius:15px;padding:14px;border-color:#e5ebef;box-shadow:0 4px 16px rgba(20,47,60,.035)}.product:hover{border-color:#a6d4ca}.product .photo{height:100px;border-radius:11px;background:linear-gradient(145deg,#f1f6f6,#e9f0f1)}',
      '.panel,.desktop-invoice-panel{border-radius:16px;border-color:#e5ebef;box-shadow:0 5px 20px rgba(20,47,60,.035)}.table{font-size:12px}.table th{background:#f4f7f8;color:#687b85}.table th,.table td{padding:13px 12px}.table tbody tr:hover{background:#f8fbfa}.desktop-invoice-panel{padding:20px}.desktop-invoice-grid{gap:16px}.desktop-empty{border-radius:14px;background:#f9fbfb}',
      '.desktop-field{gap:7px}.desktop-field label{font-size:11px;color:#657782}.desktop-field input,.desktop-field textarea{padding:11px 13px}.desktop-invoice-summary{padding:10px 2px}.desktop-invoice-summary:last-of-type{font-weight:800}',
      '.overlay{backdrop-filter:blur(5px);background:rgba(13,35,46,.48)}.dialog{border-radius:19px;padding:24px;box-shadow:0 24px 70px rgba(10,31,42,.22)}.action{border-radius:12px;padding:14px}.action:hover{background:#f3faf8}',
      '.desktop-loading{padding:28px}.desktop-muted{color:#71818b;font-size:11px}',
      '@media(max-width:1000px){.main{padding:22px}.desktop-welcome{padding:20px}}@media(max-width:720px){.main{padding:15px}.topbar{top:-15px}.desktop-welcome{padding:17px}.desktop-welcome h1{font-size:17px}.desktop-connection{display:none}}'
      ,
      /* Center each desktop workspace without scaling fonts or controls. Short pages
         sit in the visual center; longer pages naturally become scrollable. */
      '.main{display:flex;flex-direction:column;align-items:center;min-height:100vh;min-height:100dvh;overflow-y:auto;overflow-x:hidden}',
      '.topbar{width:min(100%,1120px);flex:0 0 auto}',
      '#desktopPageContent{width:min(100%,1120px);margin-block:auto;flex:0 0 auto}',
      '.desktop-invoice-grid{width:min(100%,1000px);margin-inline:auto}',
      '.desktop-invoice-panel{min-width:0}',
      '.sidebar{overflow-y:auto;overscroll-behavior:contain}',
      '@media(max-width:720px){.main{display:block;min-height:100vh}#desktopPageContent{width:100%;margin:0}.topbar{width:100%}}',
      '.main:has(.desktop-invoice-grid){height:100dvh;min-height:0;overflow:hidden;padding:8px 14px 10px;gap:6px}',
      '.main:has(.desktop-invoice-grid) .topbar{position:relative;top:auto;margin:0;padding:4px 0 7px;flex:0 0 auto}',
      '.main:has(.desktop-invoice-grid) #desktopPageContent{width:100%;max-width:none;flex:1 1 auto;min-height:0;margin:0;display:flex;flex-direction:column}',
      '.main:has(.desktop-invoice-grid) .desktop-toolbar{flex:0 0 auto;margin:0 0 6px}',
      '.desktop-invoice-grid{width:100%;max-width:none;flex:1 1 auto;min-height:0;grid-template-columns:minmax(0,1fr) 340px;gap:9px;align-items:stretch}',
      '.desktop-invoice-grid>.desktop-invoice-panel{min-height:0;overflow:hidden;padding:9px}',
      '.desktop-invoice-grid>.desktop-invoice-panel:first-child{display:flex;flex-direction:column}',
      '.desktop-invoice-grid>.desktop-invoice-panel:first-child .desktop-form{grid-template-columns:repeat(4,minmax(0,1fr));gap:7px}',
      '.desktop-invoice-grid>.desktop-invoice-panel:first-child .desktop-field.full{grid-column:span 2}',
      '.desktop-invoice-grid .desktop-field{gap:3px}',
      '.desktop-invoice-grid .desktop-field input,.desktop-invoice-grid .desktop-field select{padding:6px 8px;min-height:34px}',
      '.desktop-invoice-grid .section-head{margin:7px 0 5px}',
      '#desktopInvoiceCartRows{flex:1 1 auto;min-height:0;overflow:auto}',
      '#desktopInvoiceCartRows table{font-size:11px}',
      '#desktopInvoiceCartRows th,#desktopInvoiceCartRows td{padding:3px 4px;white-space:nowrap}',
      '#desktopInvoiceCartRows input{padding:4px 5px;min-height:29px;font-size:11px}',
      '.desktop-invoice-grid aside h3{margin:0 0 7px;font-size:14px}',
      '.desktop-invoice-grid aside .desktop-field{margin-bottom:5px}',
      '.desktop-invoice-grid aside .desktop-invoice-summary{padding:4px 1px;font-size:12px}',
      '.desktop-invoice-grid aside .desktop-actions{margin-top:7px;gap:6px}',
      '@media(max-height:760px) and (min-width:721px){.main:has(.desktop-invoice-grid){padding-top:4px;padding-bottom:5px}.desktop-invoice-grid>.desktop-invoice-panel{padding:7px}.desktop-invoice-grid .desktop-field input,.desktop-invoice-grid .desktop-field select{min-height:30px;padding:4px 7px}.desktop-invoice-grid aside .desktop-field{margin-bottom:3px}.desktop-invoice-grid aside .desktop-invoice-summary{padding:3px 1px}}',
      '@media(max-width:1050px){.main:has(.desktop-invoice-grid){height:auto;min-height:100vh;overflow-y:auto}.desktop-invoice-grid{grid-template-columns:minmax(0,1fr) 300px}}',
      '@media(max-width:760px){.main:has(.desktop-invoice-grid){height:auto;min-height:100vh;overflow-y:auto}.desktop-invoice-grid{grid-template-columns:1fr}.desktop-invoice-grid>.desktop-invoice-panel{overflow:visible}.main:has(.desktop-invoice-grid) #desktopPageContent{display:block}}'
    ].join('');
    document.head.appendChild(style);
  }
}

function desktopSetPage(name, element) {
  if(desktopLivePage==='فاکتور خرید')captureDesktopInvoiceFormState('purchase');
  if(desktopLivePage==='فاکتور فروش')captureDesktopInvoiceFormState('sale');
  if(name!=='فاکتور خرید')desktopPurchasePricesUnlocked=false;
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
  if (name === 'افزودن کالای جدید') {
    desktopLivePage = 'موجودی انبار';
    await renderDesktopLivePage('موجودی انبار');
    openDesktopLiveProductEditor();
    return;
  }
  if (name === 'دسته‌بندی کالاها') { await renderDesktopCategories(); return; }
  if (name === 'نمای کلی' || name === 'موجودی انبار' || name === 'گردش کالا') {
    host.innerHTML = [
      name === 'نمای کلی' ? '<section class="desktop-welcome"><div><span class="desktop-eyebrow">GALLERY PERSIAN · WORKSPACE</span><h1>فضای کاری گالری پرشین</h1><p>مدیریت یکپارچه فروشگاه، موجودی و امور مالی</p></div><div class="desktop-welcome-mark">گ</div></section>' : '',
      '<div class="desktop-toolbar"><input id="desktopLiveSearch" placeholder="جستجوی نام، دسته، کد یا بارکد کالا...">',
      '<button class="btn" type="button" id="desktopScanProduct">اسکن بارکد</button>',
      '<button class="btn primary" type="button" id="desktopAddProduct">＋ افزودن کالای جدید</button></div>',
      '<div class="stats">',
      '<div class="stat"><span class="label">تعداد کالاها</span><strong id="desktopLiveProductCount">—</strong><small>کالاهای فعال</small></div>',
      '<div class="stat"><span class="label">موجودی کل</span><strong id="desktopLiveStockCount">—</strong><small>جمع مقدار موجودی</small></div>',
      '<div class="stat"><span class="label">ارزش موجودی</span><strong id="desktopLiveInventoryValue">محافظت‌شده</strong><small>اطلاعات بهای خرید محرمانه است</small></div>',
      '<div class="stat"><span class="label">نیازمند بررسی</span><strong id="desktopLiveWarnings">—</strong><small>موجودی منفی یا بهای نامشخص</small></div>',
      '</div>',
      '<div class="section-head"><h3>کالاهای انبار</h3><span>برای عملیات هر کالا، کارت آن را انتخاب کنید</span></div>',
      '<div class="products" id="desktopLiveProducts"><div class="panel">در حال بارگذاری...</div></div>',
      '<p class="desktop-muted" id="desktopLiveSyncStatus">تغییرات ابتدا در دستگاه ذخیره و سپس همگام می‌شوند.</p>'
    ].join('');
    document.getElementById('desktopLiveSearch').addEventListener('input', renderDesktopLiveProducts);
    document.getElementById('desktopScanProduct').addEventListener('click', scanDesktopBarcodeForSearch);
    document.getElementById('desktopAddProduct').addEventListener('click', function() { openDesktopLiveProductEditor(); });
    await renderDesktopLiveProducts();
    return;
  }
  if (name === 'فاکتور فروش') { await renderDesktopInvoicePage('sale'); return; }
  if (name === 'فاکتور خرید') { await renderDesktopInvoicePage('purchase'); return; }
  if (name === 'فهرست فاکتورها') { await renderDesktopInvoiceRegister(); return; }
  if (name === 'صف چاپ') { await renderDesktopPrintQueue(); return; }
  if (name === 'برگشت از فروش') { await renderDesktopReturnPage('sale_return'); return; }
  if (name === 'برگشت از خرید') { await renderDesktopReturnPage('purchase_return'); return; }
  if (name === 'طرف‌حساب‌ها') { await renderDesktopSuppliers(); return; }
  if (name === 'هزینه‌های فروشگاه') { await renderDesktopExpenses(); return; }
  if (name === 'فروشنده‌ها') { await renderDesktopStaff(); return; }
  if (name === 'اسناد پرداختی') { await renderDesktopPaymentsPage(); return; }
  if (name === 'چک‌ها') { await renderDesktopChecksPage(); return; }
  if (name === 'گزارش خرید') { await renderDesktopPurchaseReport(); return; }
  if (name === 'پشتیبان‌گیری') { await renderDesktopBackupPage(); return; }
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
    'هزینه‌های فروشگاه':'ثبت تعهد هزینه و پرداخت واقعی آن به‌صورت دو سند جداگانه.',
    'اسناد پرداختی':'دفتر اسناد واقعی پرداخت و دریافت در مرحله بعد متصل می‌شود.',
    'چک‌ها':'ثبت و پیگیری چک‌ها با وضعیت وصول در مرحله بعد متصل می‌شود.',
    'گزارش خرید':'گزارش خرید و مانده تأمین‌کنندگان در مرحله بعد متصل می‌شود.',
    'فروشنده‌ها':'مدیریت کارکنان، تعهد حقوق و پرداخت واقعی در مرحله بعد متصل می‌شود.',
    'پشتیبان‌گیری':'پشتیبان‌گیری و بازیابی امن اطلاعات همین فروشگاه.',
    'تنظیمات':'تنظیمات فروشگاه و تنظیمات محرمانه محلی در مرحله بعد تکمیل می‌شود.'
  };
  host.innerHTML = '<section class="panel"><h3>' + esc(name) + '</h3><p class="desktop-muted">' + esc(descriptions[name] || 'این بخش در حال آماده‌سازی است.') + '</p></section>';
}



async function renderDesktopBackupPage() {
  const host=document.getElementById('desktopPageContent');
  host.innerHTML=[
    '<section class="panel"><h3>پشتیبان‌گیری و بازیابی</h3>',
    '<p class="desktop-muted">فایل پشتیبان شامل اطلاعات محلی، فاکتورها، پرداخت‌ها، چک‌ها و عملیات همگام‌نشده همین فروشگاه است. این کار بدون اینترنت هم انجام می‌شود. برای انتقال صف اصلی همگام‌سازی به دستگاه دیگر، ابتدا دستگاه مبدأ را آنلاین و کاملاً همگام کنید و سپس فایل تازه بگیرید.</p>',
    '<div class="desktop-actions"><button class="btn primary" id="desktopCreateBackup">ساخت فایل پشتیبان</button><button class="btn" id="desktopChooseBackup">انتخاب فایل برای بازیابی</button><input id="desktopBackupFile" type="file" accept=".json,application/json" hidden></div>',
    '<div id="desktopBackupStatus" class="desktop-muted" aria-live="polite">بازیابی ابتدا بررسی می‌شود؛ هیچ اطلاعات موجودی بدون تأیید جایگزین نخواهد شد.</div>',
    '<div id="desktopBackupPreview"></div></section>'
  ].join('');
  const status=document.getElementById('desktopBackupStatus');
  const preview=document.getElementById('desktopBackupPreview');
  document.getElementById('desktopCreateBackup').onclick=async function(){
    const button=this;button.disabled=true;status.textContent='در حال آماده‌سازی پشتیبان...';
    try{
      const json=await core().createLocalBackup({context:context()});
      const blob=new Blob([json],{type:'application/json;charset=utf-8'});
      const url=URL.createObjectURL(blob);
      const link=document.createElement('a');
      link.href=url;link.download='hesab-man-backup-'+new Date().toISOString().slice(0,10)+'.json';
      document.body.appendChild(link);link.click();link.remove();setTimeout(function(){URL.revokeObjectURL(url);},1000);
      status.textContent='فایل پشتیبان با موفقیت ساخته شد. آن را در محل امن نگهداری کنید.';
    }catch(error){status.textContent='ساخت پشتیبان انجام نشد: '+(error.message||'خطای نامشخص');}
    finally{button.disabled=false;}
  };
  const fileInput=document.getElementById('desktopBackupFile');
  document.getElementById('desktopChooseBackup').onclick=function(){fileInput.click();};
  fileInput.onchange=async function(){
    const file=fileInput.files&&fileInput.files[0];if(!file)return;
    preview.innerHTML='';status.textContent='در حال بررسی فایل پشتیبان...';
    try{
      const text=await file.text();
      const plan=await core().previewLocalBackup(text,{context:context()});
      if(plan.conflicts.length){
        status.textContent='بازیابی متوقف شد؛ '+money(plan.conflicts.length)+' تعارض وجود دارد و هیچ داده‌ای تغییر نکرده است.';
        preview.innerHTML='<div class="desktop-muted">'+plan.conflicts.slice(0,8).map(function(item){return esc(item.storeName)+' · '+esc(item.key);}).join('<br>')+'</div>';
        return;
      }
      preview.innerHTML='<div class="desktop-muted">داده جدید برای افزودن: '+money(plan.additions)+' · به‌روزرسانی cursor: '+money(plan.cursorUpdates)+' · رکوردهای یکسان: '+money(plan.identical)+' · تنظیمات اختصاصی دستگاه که حفظ می‌شوند: '+money(plan.skippedDeviceMetadata)+' · cursor اختصاصی مبدأ که منتقل نمی‌شود: '+money(plan.skippedDeviceLocalState)+'</div>';
      status.textContent='فایل معتبر است و با اطلاعات موجود تعارض ندارد.';
      if(!window.confirm('این اطلاعات به‌صورت ادغام غیرمخرب اضافه شود؟ داده‌های موجود جایگزین یا حذف نمی‌شوند.'))return;
      const result=await core().restoreLocalBackup(text,{context:context()});
      status.textContent='بازیابی انجام شد؛ '+money(result.added)+' رکورد اضافه و '+money(result.cursorUpdates)+' نشانگر همگام‌سازی به‌روزرسانی شد.';
    }catch(error){
      status.textContent='بازیابی انجام نشد: '+(error.code==='backup_pending_sync_commands_require_source_device'?'ابتدا دستگاه مبدأ را آنلاین و کامل همگام کنید و سپس فایل پشتیبان تازه بگیرید.':(error.code||error.message||'خطای نامشخص'))+'؛ داده‌های موجود حفظ شدند.';
    }finally{fileInput.value='';}
  };
}

async function reverseDesktopPayment(paymentId) {
  const reason=window.prompt('علت برگشت پرداخت را بنویسید (حداکثر ۵۰۰ حرف):');
  if(reason===null)return;
  if(!reason.trim())return notice('ثبت علت برگشت الزامی است.');
  if(!window.confirm('این پرداخت به‌صورت سند معکوس ثبت می‌شود و سابقه اصلی حذف نخواهد شد. ادامه می‌دهید؟'))return;
  try {
    const queued=await core().reverseInvoicePayment(context(),{paymentId,reason});
    try {
      const sync=await core().syncNow(context());
      const result=(sync.paymentReversalResults||[]).find(function(item){return item.commandId===queued.commandId;});
      if(result?.status==='applied')notice('برگشت پرداخت ثبت شد و مانده فاکتور دوباره محاسبه شد.');
      else notice('درخواست برگشت به‌صورت امن ذخیره شد و در صف ثبت قرار گرفت؛ تا تأیید سرور، مانده قطعی تغییر نمی‌کند.');
    } catch(syncError) {
      notice('درخواست برگشت روی این دستگاه ذخیره شد؛ پس از اتصال و همگام‌سازی ثبت نهایی انجام می‌شود.');
    }
    await renderDesktopPaymentsPage();
  } catch(error) {
    notice('برگشت پرداخت انجام نشد: '+(error.message||'خطای نامشخص'));
  }
}

async function renderDesktopPaymentsPage() {
  const host=document.getElementById('desktopPageContent');
  try {
    const storeId=context().storeId;
    const [paymentRows,allocationRows,invoices,checks,reversalCommands]=await Promise.all([
      core().listLocalEntities({storeId,entityTable:'payments'}),
      core().listLocalEntities({storeId,entityTable:'payment_allocations'}),
      core().listLocalInvoices(context()),
      core().listChecks(context()),
      core().listPaymentReversalCommands({storeId,statuses:['pending','sending']})
    ]);
    const payments=paymentRows.filter(function(row){return !row.deleted;}).map(function(row){return row.payload;});
    const allocations=allocationRows.filter(function(row){return !row.deleted;}).map(function(row){return row.payload;});
    const invoiceMap=new Map(invoices.map(function(invoice){return [String(invoice.id),invoice];}));
    const checkByPayment=new Map(checks.map(function(check){return [String(check.payment_id),check];}));
    const reversedPaymentIds=new Set(payments.filter(function(payment){return payment.reversal_of_payment_id;}).map(function(payment){return String(payment.reversal_of_payment_id);}));
    const pendingReversalIds=new Set(reversalCommands.map(function(command){return String(command.paymentId);}));
    const canManage=['owner','admin','manager'].includes(context().role);
    const rows=payments.sort(function(a,b){return String(b.paid_at||'').localeCompare(String(a.paid_at||''));}).map(function(payment){
      const linked=allocations.filter(function(item){return String(item.payment_id)===String(payment.id);});
      const invoiceNames=linked.map(function(item){return invoiceMap.get(String(item.invoice_id));})
        .filter(Boolean).map(function(invoice){return invoice.internal_number||invoice.external_number||invoice.id;});
      const methodLabels={cash:'نقدی',card:'کارت‌خوان',transfer:'کارت‌به‌کارت',cheque:'چک',credit:'اعتباری',other:'سایر'};
      const kindLabels={receipt:'دریافت فروش',debt_collection:'وصول طلب',supplier_payment:'پرداخت خرید',refund_out:'بازپرداخت فروش',refund_in:'دریافت برگشت خرید',expense_payment:'پرداخت هزینه',staff_payment:'پرداخت حقوق',reversal:'سند معکوس'};
      const linkedCheck=checkByPayment.get(String(payment.id));
      const checkStates={pending:'در انتظار وصول',cleared:'وصول‌شده',bounced:'برگشت‌خورده',returned:'عودت‌شده',cancelled:'باطل‌شده'};
      const pendingReversal=pendingReversalIds.has(String(payment.id));
      const reversed=reversedPaymentIds.has(String(payment.id));
      const state=pendingReversal?'در صف برگشت':reversed?'برگشت‌شده':payment.reversal_of_payment_id?'سند معکوس':payment.method==='cheque'?(checkStates[linkedCheck?.status]||'وضعیت چک نامشخص'):payment.is_cleared?'قطعی':'در انتظار';
      const eligible=canManage&&!payment.reversal_of_payment_id&&!reversed&&!pendingReversal&&(payment.method==='cheque'?linkedCheck?.status==='cleared':payment.is_cleared===true);
      const action=eligible?'<button class="btn btn-outline btn-sm" data-reverse-payment="'+esc(payment.id)+'">برگشت پرداخت</button>':pendingReversal?'<span class="desktop-muted">در صف ثبت</span>':'—';
      const paidAt=payment.paid_at&&Number.isFinite(Date.parse(payment.paid_at))?new Date(payment.paid_at).toLocaleDateString('fa-IR'):'—';
      return '<tr><td>'+esc(kindLabels[payment.payment_kind]||payment.payment_kind||'—')+'</td><td>'+esc(invoiceNames.join('، ')||'—')+'</td><td>'+esc(methodLabels[payment.method]||payment.method||'—')+'</td><td>'+money(payment.amount_toman)+' تومان</td><td>'+esc(paidAt)+'</td><td>'+esc(state)+'</td><td>'+esc(payment.reference_number||payment.notes||'—')+'</td><td>'+action+'</td></tr>';
    }).join('');
    host.innerHTML='<section class="panel"><div class="section-head"><h3>اسناد پرداختی و دریافتی</h3><span>فقط سوابق ثبت‌شده در دفتر مشترک</span></div><div style="overflow:auto"><table class="table"><thead><tr><th>نوع سند</th><th>فاکتور مرتبط</th><th>روش</th><th>مبلغ</th><th>تاریخ</th><th>وضعیت</th><th>شرح</th><th>عملیات</th></tr></thead><tbody>'+ (rows||'') +'</tbody></table></div>'+(payments.length?'':'<div class="desktop-empty">هنوز سند پرداخت یا دریافتی همگام‌شده‌ای وجود ندارد.</div>')+'</section>';
    host.querySelectorAll('[data-reverse-payment]').forEach(function(button){
      button.addEventListener('click',function(){reverseDesktopPayment(button.getAttribute('data-reverse-payment'));});
    });
  } catch(error) {
    host.innerHTML='<section class="panel">بارگذاری اسناد پرداختی انجام نشد: '+esc(error.message)+'</section>';
  }
}

async function renderDesktopChecksPage() {
  const host=document.getElementById('desktopPageContent');
  try {
    const storeId=context().storeId;
    const [checks,invoices,paymentRows,allocationRows]=await Promise.all([
      core().listChecks(context()),
      core().listLocalInvoices(context()),
      core().listLocalEntities({storeId,entityTable:'payments'}),
      core().listLocalEntities({storeId,entityTable:'payment_allocations'})
    ]);
    const payments=paymentRows.map(function(row){return row.payload;});
    const allocations=allocationRows.map(function(row){return row.payload;});
    const invoiceMap=new Map(invoices.map(function(invoice){return [String(invoice.id),invoice];}));
    const paymentMap=new Map(payments.map(function(payment){return [String(payment.id),payment];}));
    const manager=['owner','admin','manager'].includes(context().role);
    const statusLabels={pending:'در انتظار وصول',cleared:'وصول‌شده',bounced:'برگشت‌خورده',returned:'عودت‌شده',cancelled:'باطل‌شده'};
    const rows=[...checks].sort(function(a,b){return String(a.due_date||'').localeCompare(String(b.due_date||''));}).map(function(check){
      const payment=paymentMap.get(String(check.payment_id));
      const allocationsForPayment=allocations.filter(function(item){return String(item.payment_id)===String(check.payment_id);});
      const invoice=invoiceMap.get(String(check.invoice_id||payment?.invoice_id||allocationsForPayment[0]?.invoice_id||''));
      const invoiceNumber=invoice?(invoice.internal_number||invoice.external_number||invoice.id):'—';
      const actions=check.status==='pending'&&manager&&!check.pendingTransitionStatus
        ? '<div class="desktop-actions"><button class="btn soft" data-check-id="'+esc(check.id)+'" data-check-status="cleared">وصول شد</button><button class="btn" data-check-id="'+esc(check.id)+'" data-check-status="bounced">برگشت خورد</button><button class="btn" data-check-id="'+esc(check.id)+'" data-check-status="returned">عودت شد</button><button class="btn" data-check-id="'+esc(check.id)+'" data-check-status="cancelled">باطل شد</button></div>'
        : '—';
      const due=check.due_date&&Number.isFinite(Date.parse(check.due_date))?new Date(check.due_date+'T00:00:00Z').toLocaleDateString('fa-IR'):'—';
      const direction=check.check_direction==='received'?'دریافتی':'پرداختی';
      return '<tr><td>'+esc(direction)+'</td><td>'+esc(check.serial_number||'—')+'</td><td>'+esc(check.bank_name||'—')+'</td><td>'+esc(invoiceNumber)+'</td><td>'+money(check.amount_toman)+' تومان</td><td>'+esc(due)+'</td><td>'+esc(check.pendingTransitionStatus?'در صف ثبت: '+(statusLabels[check.pendingTransitionStatus]||check.pendingTransitionStatus):(statusLabels[check.status]||check.status||'—'))+'</td><td>'+actions+'</td></tr>';
    }).join('');
    host.innerHTML='<section class="panel"><div class="section-head"><h3>دفتر چک‌ها</h3><span>تغییر وضعیت برای مدیر؛ ثبت آفلاین در صف و نهایی‌سازی پس از همگام‌سازی</span></div><div style="overflow:auto"><table class="table"><thead><tr><th>جهت</th><th>شناسه چک</th><th>بانک</th><th>فاکتور</th><th>مبلغ</th><th>سررسید</th><th>وضعیت</th><th>اقدام</th></tr></thead><tbody>'+rows+'</tbody></table></div>'+(checks.length?'':'<div class="desktop-empty">هنوز چکی در دفتر مشترک ثبت نشده است.</div>')+'</section>';
    host.querySelectorAll('[data-check-status]').forEach(function(button){
      button.addEventListener('click',function(){
        transitionDesktopCheck(button.getAttribute('data-check-id'),button.getAttribute('data-check-status'));
      });
    });
  } catch(error) {
    host.innerHTML='<section class="panel">بارگذاری دفتر چک‌ها انجام نشد: '+esc(error.message)+'</section>';
  }
}

async function transitionDesktopCheck(checkId,newStatus) {
  if(!['owner','admin','manager'].includes(context().role))return notice('تغییر وضعیت چک فقط برای مدیر مجاز است.');
  const labels={cleared:'وصول‌شده',bounced:'برگشت‌خورده',returned:'عودت‌شده',cancelled:'باطل‌شده'};
  if(!window.confirm('وضعیت این چک به «'+labels[newStatus]+'» تغییر کند؟ این عملیات در سوابق مالی ثبت می‌شود.'))return;
  try {
    const result=await core().transitionCheckStatus(context(),{checkId,newStatus});
    if(result?.queued){
      notice('درخواست تغییر وضعیت روی همین دستگاه ذخیره شد؛ پس از اتصال اینترنت و همگام‌سازی، ثبت نهایی و محاسبه مانده انجام می‌شود.');
      await renderDesktopChecksPage();
      return;
    }
    await core().syncNow(context());
    notice('وضعیت چک ثبت شد و مانده فاکتور دوباره محاسبه شد.');
    await renderDesktopChecksPage();
  } catch(error) {
    notice('تغییر وضعیت چک انجام نشد: '+error.message);
  }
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
    const value = null;
    const warnings = desktopLiveProducts.filter(function(product) { return product.inventoryStatus === 'reconciliation_required' || Number(product.stock) < 0 || (product.inventoryValue == null && Number(product.stock) !== 0); }).length;
    document.getElementById('desktopLiveProductCount').textContent = desktopLiveProducts.length.toLocaleString('fa-IR');
    document.getElementById('desktopLiveStockCount').textContent = quantity.toLocaleString('fa-IR');
    document.getElementById('desktopLiveInventoryValue').textContent = 'محافظت‌شده';
    document.getElementById('desktopLiveWarnings').textContent = warnings.toLocaleString('fa-IR');
    host.innerHTML = filtered.length ? filtered.map(function(product) {
      const stockLabel = product.inventoryStatus === 'reconciliation_required' ? 'نیازمند تطبیق موجودی' : money(product.stock) + ' ' + (product.unit_name || 'عدد'); return '<div class="product" role="button" tabindex="0" data-product-id="' + esc(product.id) + '"><div class="photo">📦</div><b>' + esc(product.name) + ' <span class="stock">' + esc(stockLabel) + '</span></b><small>' + esc(product.categoryName || 'بدون دسته‌بندی') + '</small><div class="price">' + money(product.sale_price_toman) + ' تومان</div></div>';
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
  document.getElementById('pMeta').textContent = (product.categoryName || 'بدون دسته‌بندی') + ' · موجودی: ' + (product.inventoryStatus === 'reconciliation_required' ? 'نیازمند تطبیق؛ فروش تا بررسی متوقف است' : money(product.stock) + ' ' + (product.unit_name || 'عدد'));
  document.getElementById('overlay').classList.add('show');
}

async function viewDesktopLiveProductDetails() {
  if (!desktopLiveSelection) return;
  try {
    const state = await core().getProductInventory(context(), desktopLiveSelection.id);
    notice('نام کالا: ' + desktopLiveSelection.name + '\nموجودی: ' + money(state.quantity) + '\nتعداد گردش ثبت‌شده: ' + state.movementCount + '\nاطلاعات بهای خرید و ارزش موجودی در این صفحه نمایش داده نمی‌شود.');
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
    '<div class="desktop-field"><label>بارکد</label><div style="display:flex;gap:7px"><input id="desktopLiveBarcode" inputmode="numeric" value="' + esc(product ? product.barcode : '') + '"><button class="btn" type="button" id="desktopScanEditBarcode">اسکن</button></div></div>',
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
  document.getElementById('desktopScanEditBarcode').addEventListener('click', scanDesktopBarcodeForEditor);
  document.getElementById('desktopLiveCancelProduct').addEventListener('click', closeDesktopLiveProductEditor);
  if (product) document.getElementById('desktopLiveArchiveProduct').addEventListener('click', function() { archiveDesktopLiveProduct(product.id); });
  overlay.classList.add('show');
}

function closeDesktopLiveProductEditor() {
  const overlay = document.getElementById('desktopLiveProductEditor');
  if (overlay) overlay.classList.remove('show');
}

async function scanDesktopBarcodeForEditor() {
  try {
    const code=await core().scanBarcode({title:'اسکن بارکد کالا',facingMode:'user'});
    if(code){const input=document.getElementById('desktopLiveBarcode');if(input)input.value=code;}
  } catch(error) { notice(error.message==='barcode_camera_requires_secure_context'?'برای استفاده از دوربین، برنامه باید از HTTPS باز شود.':'دسترسی دوربین ممکن نشد؛ مجوز دوربین را بررسی کنید.'); }
}

async function scanDesktopBarcodeForSearch() {
  try {
    const code=await core().scanBarcode({title:'اسکن بارکد کالا',facingMode:'user'});
    if(code){const input=document.getElementById('desktopLiveSearch');input.value=code;input.dispatchEvent(new Event('input',{bubbles:true}));}
  } catch(error) { notice(error.message==='barcode_camera_requires_secure_context'?'برای استفاده از دوربین، برنامه باید از HTTPS باز شود.':'دسترسی دوربین ممکن نشد؛ مجوز دوربین را بررسی کنید.'); }
}

async function scanDesktopBarcodeForInvoice(kind) {
  try {
    const code=await core().scanBarcode({title:'اسکن بارکد و افزودن کالا به فاکتور',facingMode:'user'});
    if(!code)return;
    if(!desktopLiveProducts.length)desktopLiveProducts=await core().listProducts(context());
    const normalize=core().normalizeBarcode||function(value){return String(value||'').trim();};
    const product=desktopLiveProducts.find(function(item){return normalize(item.barcode)===normalize(code);});
    if(!product)return notice('کالایی با این بارکد ثبت نشده است؛ ابتدا کالا را تعریف کنید.');
    desktopLiveSelection=product;
    await desktopAddProductToInvoice(kind);
  } catch(error) { notice(error.message==='barcode_camera_requires_secure_context'?'برای استفاده از دوربین، برنامه باید از HTTPS باز شود.':'دسترسی دوربین یا افزودن کالا انجام نشد: '+error.message); }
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
    categoryName: document.getElementById('desktopLiveCategory').value.trim() || null,
    sku: document.getElementById('desktopLiveSku').value.trim() || null,
    barcode: core().normalizeBarcode(document.getElementById('desktopLiveBarcode').value) || null,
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




function bytesToHex(bytes){return Array.from(bytes).map(function(b){return b.toString(16).padStart(2,'0');}).join('');}
function hexToBytes(hex){return new Uint8Array((hex.match(/.{2}/g)||[]).map(function(pair){return parseInt(pair,16);}));}
async function deriveDesktopPrivacyPinHash(pin,saltHex){
  const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(pin),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:hexToBytes(saltHex),iterations:310000,hash:'SHA-256'},material,256);
  return bytesToHex(new Uint8Array(bits));
}
async function toggleDesktopPurchasePriceAccess(){
  if(desktopPurchasePricesUnlocked){desktopPurchasePricesUnlocked=false;await renderDesktopInvoicePage('purchase');return notice('قیمت‌های خرید قفل شدند.');}
  const savedHash=localStorage.getItem('hesab-man-privacy-pin-v2-hash');
  const savedSalt=localStorage.getItem('hesab-man-privacy-pin-v2-salt');
  if(!savedHash||!savedSalt){
    openDesktopLiveForm('ایجاد رمز محلی قیمت خرید',[
      ['رمز چهاررقمی','pin','','','password'],
      ['تکرار رمز','confirm','','','password']
    ],async function(values){
      if(!/^\d{4}$/.test(values.pin)||values.pin!==values.confirm)return notice('رمز باید چهار رقم یکسان و تأییدشده باشد.');
      const salt=crypto.getRandomValues(new Uint8Array(16));
      const saltHex=bytesToHex(salt);
      const hash=await deriveDesktopPrivacyPinHash(values.pin,saltHex);
      localStorage.setItem('hesab-man-privacy-pin-v2-salt',saltHex);
      localStorage.setItem('hesab-man-privacy-pin-v2-hash',hash);
      desktopPurchasePricesUnlocked=true;
      await renderDesktopInvoicePage('purchase');
      notice('رمز محلی تنظیم شد؛ قیمت خرید باز است.');
    });
  }else{
    openDesktopLiveForm('ورود رمز قیمت خرید',[['رمز چهاررقمی','pin','','','password']],async function(values){
      if(!/^\d{4}$/.test(values.pin))return notice('رمز باید چهار رقم باشد.');
      const hash=await deriveDesktopPrivacyPinHash(values.pin,savedSalt);
      if(hash!==savedHash)return notice('رمز اشتباه است.');
      desktopPurchasePricesUnlocked=true;
      await renderDesktopInvoicePage('purchase');
      notice('قیمت خرید باز شد.');
    });
  }
}

async function renderDesktopInvoicePage(kind) {
  const host=document.getElementById('desktopPageContent');
  const cart=desktopInvoiceCarts[kind];
  const purchase=kind==='purchase';
  if(purchase&&!['owner','admin','manager'].includes(context().role)){
    host.innerHTML='<section class="panel">دسترسی ثبت فاکتور خرید برای نقش فعلی مجاز نیست.</section>';return;
  }
  try {
    desktopInvoiceSuppliers=purchase?await core().listSuppliers(context()):[];
    const supplierOptions=desktopInvoiceSuppliers.map(function(s){return '<option value="'+esc(s.id)+'">'+esc(s.name)+'</option>';}).join('');
    host.innerHTML=[
      '<div class="desktop-toolbar"><span class="desktop-muted">'+(purchase?'ثبت خرید و افزایش موجودی':'ثبت فروش و کنترل موجودی')+'</span><select id="desktopInvoicePrintWidth" aria-label="اندازه کاغذ چاپ"><option value="58">رسید ۵۸ میلی‌متر</option><option value="80">رسید ۸۰ میلی‌متر</option><option value="210">فاکتور A4</option></select>'+(purchase?'<button class="btn" id="desktopPurchasePrivacy">'+(desktopPurchasePricesUnlocked?'قفل قیمت‌ها':'نمایش قیمت‌ها')+'</button>':'')+((!purchase||desktopPurchasePricesUnlocked)?'<button class="btn" id="desktopInvoiceScanBarcode">اسکن بارکد و افزودن کالا</button>':'')+'<button class="btn" id="desktopInvoiceBack">بازگشت به انبار</button></div>',
      '<div class="desktop-invoice-grid">',
      '<section class="desktop-invoice-panel">',
      '<div class="desktop-form">',
      purchase?'<div class="desktop-field full"><label>تأمین‌کننده</label><select id="desktopInvoiceSupplier"><option value="">انتخاب تأمین‌کننده</option>'+supplierOptions+'</select></div>':'<div class="desktop-field"><label>نام مشتری (اختیاری؛ بدون حساب دائمی)</label><input id="desktopInvoiceCustomer" placeholder="مشتری گذری"></div>',
      '<div class="desktop-field"><label>شماره فاکتور (اختیاری)</label><input id="desktopInvoiceNumber" placeholder="شماره دستی"></div>',
      '<div class="desktop-field"><label>تاریخ شمسی</label><input id="desktopInvoiceDate" value="'+new Date().toLocaleDateString('fa-IR')+'"></div>',
      '<div class="desktop-field"><label>تخفیف کل فاکتور (تومان)</label><input id="desktopInvoiceDiscount" type="text" dir="ltr" '+(purchase&&!desktopPurchasePricesUnlocked?'disabled':'inputmode="numeric" autocomplete="off"')+' value="0"></div>',
      '</div>',
      '<div class="section-head"><h3>اقلام فاکتور</h3><span>برای افزودن کالا از انبار، کارت کالا را انتخاب کنید</span></div>',
      '<div id="desktopInvoiceCartRows"></div>',
      '<div class="desktop-muted">قیمت خرید در فرم و جدول با حالت مخفی نمایش داده می‌شود. در فروش، بهای تمام‌شده از میانگین موزون دفتر موجودی گرفته می‌شود.</div>',
      '</section>',
      '<aside class="desktop-invoice-panel">',
      '<h3>پرداخت و تسویه</h3>',
      '<div class="desktop-field"><label>روش پرداخت</label><select id="desktopInvoicePaymentMode">'+(purchase?'<option value="cash">نقدی</option><option value="card">کارت</option><option value="transfer">حواله</option><option value="cheque">چک</option><option value="mixed">ترکیبی: نقد + چک</option><option value="credit">نسیه / مانده</option>':'<option value="cash">نقدی</option><option value="card">کارت</option><option value="transfer">حواله</option><option value="credit">نسیه / مانده</option>')+'</select></div>',
      '<div class="desktop-field"><label>مبلغ پرداختی (تومان؛ خالی = کل فاکتور)</label><input id="desktopInvoicePaid" '+(purchase&&!desktopPurchasePricesUnlocked?'type="password" disabled':'inputmode="numeric"')+' placeholder="0"></div>',
      '<div class="desktop-field"><label>روش دریافت اولیه در حالت نسیه</label><select id="desktopInvoiceInitialMethod"><option value="cash">نقدی</option><option value="card">کارت</option><option value="transfer">حواله</option></select></div>',
      '<div id="desktopInvoiceMixedFields" style="display:none"><div class="desktop-field"><label>مبلغ نقدی (تومان)</label><input id="desktopInvoiceCash" '+(purchase&&!desktopPurchasePricesUnlocked?'type="password" disabled':'inputmode="numeric"')+' value="0"></div><div class="desktop-field"><label>مبلغ چک (تومان)</label><input id="desktopInvoiceCheque" '+(purchase&&!desktopPurchasePricesUnlocked?'type="password" disabled':'inputmode="numeric"')+' value="0"></div></div>',
      '<div class="desktop-field" id="desktopInvoiceDueField" style="display:none"><label>سررسید چک (شمسی)</label><input id="desktopInvoiceDue" placeholder="۱۴۰۵/۱۰/۰۵"></div>',
      '<div class="desktop-field"><label>شماره چک / مرجع</label><input id="desktopInvoiceReference"></div>',
      '<div class="desktop-field"><label>توضیحات</label><input id="desktopInvoiceNotes"></div>',
      '<div class="divider"></div>',
      '<div class="desktop-invoice-summary"><span>جمع قبل از تخفیف</span><b id="desktopInvoiceSubtotal">—</b></div>',
      '<div class="desktop-invoice-summary"><span>تخفیف</span><b id="desktopInvoiceDiscountTotal">—</b></div>',
      '<div class="desktop-invoice-summary"><span>مبلغ نهایی</span><b id="desktopInvoiceTotal">—</b></div>',
      '<div class="desktop-invoice-summary"><span>پرداخت قطعی</span><b id="desktopInvoiceCleared">—</b></div>',
      '<div class="desktop-invoice-summary"><span>چک در انتظار وصول</span><b id="desktopInvoicePendingCheque">—</b></div>',
      '<div class="desktop-actions"><button class="btn primary" id="desktopInvoiceSave" '+(purchase&&!desktopPurchasePricesUnlocked?'disabled':'')+'>ثبت فاکتور</button><button class="btn" id="desktopInvoiceSavePrint" '+(purchase&&!desktopPurchasePricesUnlocked?'disabled':'')+'>ثبت و چاپ فاکتور</button></div>',
      '</aside></div>'
    ].join('');
    restoreDesktopInvoiceFormState(kind);
    bindDesktopInvoiceFormState(kind);
    document.getElementById('desktopInvoiceBack').onclick=function(){desktopSetPage('موجودی انبار');};
    const scanInvoiceButton=document.getElementById('desktopInvoiceScanBarcode');if(scanInvoiceButton)scanInvoiceButton.onclick=function(){scanDesktopBarcodeForInvoice(kind);};
    const privacyButton=document.getElementById('desktopPurchasePrivacy');if(privacyButton)privacyButton.onclick=toggleDesktopPurchasePriceAccess;
    document.getElementById('desktopInvoicePaymentMode').onchange=function(){renderDesktopInvoicePaymentFields();updateDesktopInvoiceTotals(kind);};
    ['desktopInvoicePaid','desktopInvoiceCash','desktopInvoiceCheque','desktopInvoiceDue'].forEach(function(id){const el=document.getElementById(id);if(el)el.addEventListener('input',function(){updateDesktopInvoiceTotals(kind);});});
    document.getElementById('desktopInvoiceDiscount').addEventListener('input',function(){updateDesktopInvoiceTotals(kind);});
    document.getElementById('desktopInvoiceSave').onclick=function(){saveDesktopInvoice(kind,false);};
    document.getElementById('desktopInvoiceSavePrint').onclick=function(){saveDesktopInvoice(kind,true);};
    renderDesktopInvoicePaymentFields();
    renderDesktopInvoiceCart(kind);
  } catch(error) {
    host.innerHTML='<section class="panel">آماده‌سازی فاکتور انجام نشد: '+esc(error.message)+'</section>';
  }
}


function captureDesktopInvoiceFormState(kind) {
  const ids=['desktopInvoiceSupplier','desktopInvoiceCustomer','desktopInvoiceNumber','desktopInvoiceDate','desktopInvoiceDiscount','desktopInvoicePaymentMode','desktopInvoicePaid','desktopInvoiceInitialMethod','desktopInvoiceCash','desktopInvoiceCheque','desktopInvoiceDue','desktopInvoiceReference','desktopInvoiceNotes'];
  const state=desktopInvoiceFormState[kind]||{};
  ids.forEach(function(id){const el=document.getElementById(id);if(el)state[id]=el.value;});
  desktopInvoiceFormState[kind]=state;
}
function restoreDesktopInvoiceFormState(kind) {
  const state=desktopInvoiceFormState[kind]||{};
  Object.keys(state).forEach(function(id){const el=document.getElementById(id);if(el)el.value=state[id];});
}
function bindDesktopInvoiceFormState(kind) {
  const ids=['desktopInvoiceSupplier','desktopInvoiceCustomer','desktopInvoiceNumber','desktopInvoiceDate','desktopInvoiceDiscount','desktopInvoicePaymentMode','desktopInvoicePaid','desktopInvoiceInitialMethod','desktopInvoiceCash','desktopInvoiceCheque','desktopInvoiceDue','desktopInvoiceReference','desktopInvoiceNotes'];
  ids.forEach(function(id){
    const el=document.getElementById(id);if(!el)return;
    const save=function(){desktopInvoiceFormState[kind]=desktopInvoiceFormState[kind]||{};desktopInvoiceFormState[kind][id]=el.value;};
    el.addEventListener('input',save);el.addEventListener('change',save);
  });
}

function renderDesktopInvoicePaymentFields() {
  const mode=document.getElementById('desktopInvoicePaymentMode')?.value;
  const mixed=document.getElementById('desktopInvoiceMixedFields');
  const due=document.getElementById('desktopInvoiceDueField');
  if(mixed)mixed.style.display=mode==='mixed'?'block':'none';
  if(due)due.style.display=(mode==='cheque'||mode==='mixed')?'block':'none';
}
function renderDesktopInvoiceCart(kind) {
  const host=document.getElementById('desktopInvoiceCartRows');
  if(!host)return;
  const cart=desktopInvoiceCarts[kind];
  if(!cart.length){host.innerHTML='<div class="desktop-empty">هنوز کالایی به فاکتور اضافه نشده است.</div>';updateDesktopInvoiceTotals(kind);return;}
  host.innerHTML='<table><thead><tr><th>کالا</th><th>تعداد</th><th>قیمت واحد (تومان)</th><th>تخفیف ردیف (تومان)</th><th>مبلغ نهایی</th><th></th></tr></thead><tbody>'+cart.map(function(item,index){
    const gross=Number(item.qty||0)*Number(item.price||0);
    return '<tr><td>'+esc(item.name)+'</td><td><input data-invoice-qty="'+index+'" inputmode="decimal" value="'+esc(item.qty)+'" style="width:62px"></td><td><input data-invoice-price="'+index+'" '+(kind==='purchase'&&!desktopPurchasePricesUnlocked?'type="password" disabled':'inputmode="numeric"')+' value="'+esc(item.price)+'" style="width:105px"></td><td><input data-invoice-line-discount="'+index+'" '+(kind==='purchase'&&!desktopPurchasePricesUnlocked?'disabled':'inputmode="numeric"')+' value="'+esc(item.lineDiscount||0)+'" style="width:105px"></td><td>'+(kind==='purchase'&&!desktopPurchasePricesUnlocked?'••••':money(Math.max(0,gross-Number(item.lineDiscount||0))))+'</td><td><button class="btn" data-invoice-remove="'+index+'">حذف</button></td></tr>';
  }).join('')+'</tbody></table>';
  host.querySelectorAll('[data-invoice-qty]').forEach(function(input){input.onchange=function(){cart[Number(input.dataset.invoiceQty)].qty=Number(input.value);renderDesktopInvoiceCart(kind);};});
  host.querySelectorAll('[data-invoice-price]').forEach(function(input){input.onchange=function(){cart[Number(input.dataset.invoicePrice)].price=Number(input.value);renderDesktopInvoiceCart(kind);};});
  host.querySelectorAll('[data-invoice-line-discount]').forEach(function(input){input.addEventListener('input',function(){cart[Number(input.dataset.invoiceLineDiscount)].lineDiscount=input.value;updateDesktopInvoiceTotals(kind);});input.addEventListener('change',function(){cart[Number(input.dataset.invoiceLineDiscount)].lineDiscount=input.value;updateDesktopInvoiceTotals(kind);});});
  host.querySelectorAll('[data-invoice-remove]').forEach(function(button){button.onclick=function(){cart.splice(Number(button.dataset.invoiceRemove),1);renderDesktopInvoiceCart(kind);};});
  updateDesktopInvoiceTotals(kind);
}
function getDesktopInvoiceCalculation(kind) {
  const discount=core().parseToman(document.getElementById('desktopInvoiceDiscount')?.value||0);
  return core().prepareLegacyInvoice({
    type:kind,
    items:desktopInvoiceCarts[kind].map(function(item){
      return {productId:item.productId,name:item.name,price:item.price,costPrice:item.costPrice||0,qty:item.qty,lineDiscount:item.lineDiscount||0};
    }),
    invoiceDiscount:discount
  });
}
function updateDesktopInvoiceTotals(kind) {
  const cart=desktopInvoiceCarts[kind];
  let calculation=null;
  try { if(cart.length)calculation=getDesktopInvoiceCalculation(kind); } catch(error) { console.warn('Invoice totals need valid line values',error); }
  const set=function(id,value){const el=document.getElementById(id);if(el)el.textContent=value;};
  if(!calculation){set('desktopInvoiceSubtotal','—');set('desktopInvoiceDiscountTotal','—');set('desktopInvoiceTotal','—');set('desktopInvoiceCleared','—');set('desktopInvoicePendingCheque','—');return;}
  if(kind==='purchase'&&!desktopPurchasePricesUnlocked){set('desktopInvoiceSubtotal','••••');set('desktopInvoiceDiscountTotal','••••');set('desktopInvoiceTotal','••••');set('desktopInvoiceCleared','••••');set('desktopInvoicePendingCheque','••••');return;}
  set('desktopInvoiceSubtotal',money(calculation.subtotal));
  set('desktopInvoiceDiscountTotal',money(calculation.totalDiscount));
  set('desktopInvoiceTotal',money(calculation.total));
  try{
    const rows=buildDesktopPaymentRows(kind,calculation.total);
    const status=core().calculatePaymentStatus({type:kind,invoiceTotal:calculation.total,payments:rows.map(row=>({method:row.method,amount:row.amount,status:row.method==='cheque'?'pending':'cleared'}))});
    set('desktopInvoiceCleared',money(status.clearedAmount));
    set('desktopInvoicePendingCheque',money(status.pendingChequeAmount));
  }catch(error){set('desktopInvoiceCleared','—');set('desktopInvoicePendingCheque','—');}
}
function buildDesktopPaymentRows(kind,total) {
  const mode=document.getElementById('desktopInvoicePaymentMode')?.value||'cash';
  const paidInput=document.getElementById('desktopInvoicePaid')?.value;
  const paid=paidInput===''||paidInput==null?(mode==='credit'?0:total):core().parseToman(paidInput);
  const rows=[];
  const base={
    paidAt:desktopInvoiceDateIso(document.getElementById('desktopInvoiceDate')?.value),
    referenceNumber:document.getElementById('desktopInvoiceReference')?.value||'',
    notes:document.getElementById('desktopInvoiceNotes')?.value||''
  };
  if(mode==='mixed'){
    const cash=core().parseToman(document.getElementById('desktopInvoiceCash')?.value||0);
    const cheque=core().parseToman(document.getElementById('desktopInvoiceCheque')?.value||0);
    if(cash>0)rows.push({...base,method:'cash',amount:cash});
    if(cheque>0)rows.push({...base,method:'cheque',amount:cheque,checkDueDate:desktopInvoiceDueIso(document.getElementById('desktopInvoiceDue')?.value)});
  } else if(mode==='credit') {
    if(paid>0)rows.push({...base,method:document.getElementById('desktopInvoiceInitialMethod')?.value||'cash',amount:paid});
  } else if(paid>0) {
    rows.push({...base,method:mode,amount:paid,...(mode==='cheque'?{checkDueDate:desktopInvoiceDueIso(document.getElementById('desktopInvoiceDue')?.value)}:{})});
  }
  core().calculatePaymentStatus({type:kind,invoiceTotal:total,payments:rows.map(row=>({method:row.method,amount:row.amount,status:row.method==='cheque'?'pending':'cleared'}))});
  return rows;
}
function desktopInvoiceDateIso(value) {
  const parsed=core().jalaliToGregorian(value);
  return new Date(parsed.iso+'T12:00:00.000Z').toISOString();
}
function desktopInvoiceDueIso(value) { return core().jalaliToGregorian(value).iso; }

async function saveDesktopInvoice(kind,shouldPrint) {
  const cart=desktopInvoiceCarts[kind];
  if(!cart.length)return notice('ابتدا کالا به فاکتور اضافه کنید.');
  const purchase=kind==='purchase';
  if(purchase&&!desktopPurchasePricesUnlocked)return notice('برای ثبت یا چاپ فاکتور خرید ابتدا قیمت‌ها را با رمز محلی باز کنید.');
  const supplierId=purchase?document.getElementById('desktopInvoiceSupplier')?.value:null;
  const supplier=purchase?desktopInvoiceSuppliers.find(function(s){return s.id===supplierId;}):null;
  if(purchase&&!supplier)return notice('تأمین‌کننده را انتخاب کنید.');
  const cartSnapshot=cart.map(function(item){return {...item};});
  try {
    if(purchase){
      for(const item of cartSnapshot)if(!Number.isSafeInteger(Number(item.price))||Number(item.price)<=0)return notice('قیمت خرید هر کالا را وارد کنید.');
    } else {
      for(const item of cartSnapshot){
        const state=await core().getProductInventory(context(),item.productId);
        if(Number(state.quantity)<Number(item.qty))return notice('موجودی '+item.name+' کافی نیست.');
        if(state.averageCost===null||state.averageCost===undefined||!Number.isSafeInteger(Number(state.averageCost)))return notice('بهای تمام‌شده تاریخی '+item.name+' مشخص نیست؛ فروش متوقف شد.');
        item.costPrice=Number(state.averageCost);
      }
    }
    const discount=core().parseToman(document.getElementById('desktopInvoiceDiscount')?.value||0);
    const calculation=core().prepareLegacyInvoice({
      type:kind,
      items:cartSnapshot.map(function(item){return {productId:item.productId,name:item.name,price:item.price,costPrice:item.costPrice||0,qty:item.qty,lineDiscount:item.lineDiscount||0};}),
      invoiceDiscount:discount
    });
    const paymentRows=buildDesktopPaymentRows(kind,calculation.total);
    const paymentStatus=core().calculatePaymentStatus({type:kind,invoiceTotal:calculation.total,payments:paymentRows.map(function(row){return {method:row.method,amount:row.amount,status:row.method==='cheque'?'pending':'cleared'};})});
    const issuedAt=desktopInvoiceDateIso(document.getElementById('desktopInvoiceDate').value);
    const draft=await core().createInvoiceDraft(context(),{
      invoiceKind:kind,calculation,
      items:cartSnapshot.map(function(item){return {sku:item.sku||null,unitName:item.unitName||'عدد',productName:item.name};}),
      issuedAt,externalNumber:document.getElementById('desktopInvoiceNumber').value.trim()||null,
      supplierId:supplierId||null,
      counterpartyName:purchase?(supplier?.name||''):document.getElementById('desktopInvoiceCustomer').value.trim(),
      counterpartyPhone:supplier?.phone||'',
      notes:document.getElementById('desktopInvoiceNotes').value.trim()
    });
    for(const row of paymentRows){
      await core().recordInvoicePayment(context(),{
        invoiceId:draft.invoiceId,invoiceKind:kind,method:row.method,amount:row.amount,
        paidAt:row.paidAt,checkDueDate:row.checkDueDate,
        checkSerialNumber:row.method==='cheque'?row.referenceNumber:undefined,
        referenceNumber:row.referenceNumber,notes:row.notes
      });
    }
    desktopInvoiceCarts[kind]=[];
    desktopInvoiceFormState[kind]={};
    let posting;
    try{posting=await core().postInvoiceDraft(context(),draft.invoiceId);}
    catch(error){console.error('Invoice draft saved but finalization failed:',error);posting={status:'queued',error:error.cause?.message||error.message||'خطای نامشخص',code:error.code||null};}
    if(shouldPrint)printDesktopInvoice(kind,calculation,cartSnapshot,{supplier:supplier,counterpartyName:purchase?(supplier?.name||''):document.getElementById('desktopInvoiceCustomer')?.value.trim(),invoiceNumber:document.getElementById('desktopInvoiceNumber').value.trim(),date:document.getElementById('desktopInvoiceDate').value,paymentRows:paymentRows,paymentStatus:paymentStatus,notes:document.getElementById('desktopInvoiceNotes')?.value.trim(),printWidthMm:Number(document.getElementById('desktopInvoicePrintWidth')?.value||58)});
    await renderDesktopInvoicePage(kind);
    notice(posting.status==='posted'?'فاکتور ثبت و در دفتر مشترک نهایی شد.':posting.status==='awaiting_manager'?'فاکتور برای نهایی‌سازی مدیر در صف قرار گرفت.':posting.error?'فاکتور ذخیره شد اما نهایی‌سازی نشد: '+posting.error+(posting.code?' ('+posting.code+')':'')+'؛ از «فهرست فاکتورها» تلاش مجدد کنید.':'فاکتور در دستگاه ذخیره شد و پس از اتصال همگام می‌شود.');
  } catch(error) {
    notice('ثبت فاکتور انجام نشد: '+error.message);
  }
}
function printDesktopInvoice(kind,calculation,items,meta) {
  if(kind==='purchase'&&!desktopPurchasePricesUnlocked)return notice('برای چاپ فاکتور خرید ابتدا قیمت‌ها را باز کنید.');
  let area=document.getElementById('desktopPrintArea');
  if(!area){area=document.createElement('div');area.id='desktopPrintArea';document.body.appendChild(area);}
  const width=Number(meta.printWidthMm||58);
  if(width===58||width===80){
    area.innerHTML=core().renderInvoiceReceipt({kind,calculation,meta,widthMm:width});
  }else{
  const rows=calculation.lines.map(function(line,index){
    return '<tr><td>'+(index+1)+'</td><td>'+esc(line.productNameSnapshot)+'</td><td>'+money(line.quantity)+'</td><td>'+money(line.unitPriceSnapshot)+'</td><td>'+money(line.lineDiscount)+'</td><td>'+money(line.finalAmount)+'</td></tr>';
  }).join('');
  const supplier=meta.supplier?meta.supplier.name:(document.getElementById('desktopInvoiceCustomer')?.value||'مشتری گذری');
  area.innerHTML='<h2>حساب من ۲۱</h2><h3>'+(kind==='sale'?'فاکتور فروش':'فاکتور خرید')+'</h3><p>شماره: '+esc(meta.invoiceNumber||'—')+' | تاریخ: '+esc(meta.date||'')+'</p><p>طرف حساب: '+esc(supplier||'—')+'</p><table style="width:100%;border-collapse:collapse" border="1"><thead><tr><th>ردیف</th><th>شرح کالا</th><th>تعداد</th><th>قیمت واحد</th><th>تخفیف ردیف</th><th>مبلغ نهایی</th></tr></thead><tbody>'+rows+'</tbody></table><p>جمع قبل از تخفیف: '+money(calculation.subtotal)+' تومان</p><p>تخفیف ردیف: '+money(calculation.lineDiscountTotal)+' تومان</p><p>تخفیف کل فاکتور: '+money(calculation.invoiceDiscount)+' تومان</p><h3>مبلغ نهایی: '+money(calculation.total)+' تومان</h3><p>پرداخت قطعی: '+money(meta.paymentStatus.clearedAmount)+' تومان</p><p>چک در انتظار وصول: '+money(meta.paymentStatus.pendingChequeAmount)+' تومان</p><p>مانده تا تسویه قطعی: '+money(meta.paymentStatus.remainingToSettle)+' تومان</p><p>مهر و امضا</p>';
  }
  window.print();
}

let desktopPrintQueueBusy = false;

let desktopPrintQueueCount = null;

async function refreshDesktopPrintQueueBadge() {
  const button = document.getElementById('desktopPrintQueueButton');
  if (!button || !core() || !context()) return;
  if (!navigator.onLine) {
    button.textContent = 'صف چاپ (آفلاین)';
    return;
  }
  try {
    const supabase = await core().getSupabaseClient();
    const jobs = await core().listQueuedPrintJobs(supabase, context().deviceId);
    desktopPrintQueueCount = jobs.length;
    button.textContent = 'صف چاپ (' + money(jobs.length) + ')';
    button.title = jobs.length ? 'درخواست چاپ منتظر اقدام شماست' : 'درخواست چاپی در صف نیست';
  } catch (error) {
    console.warn('Desktop print queue badge refresh deferred:', error);
    button.textContent = 'صف چاپ (—)';
  }
}

async function renderDesktopPrintQueue() {
  const host = document.getElementById('desktopPageContent');
  if (!host || desktopPrintQueueBusy) return;
  desktopPrintQueueBusy = true;
  host.innerHTML = '<section class="panel"><h3>صف چاپ رسیدهای موبایل</h3><p class="desktop-muted">در حال بررسی درخواست‌های چاپ این لپ‌تاپ…</p></section>';
  try {
    if (!navigator.onLine) {
      host.innerHTML = '<section class="panel"><h3>صف چاپ رسیدهای موبایل</h3><p class="desktop-muted">برای دریافت درخواست‌های جدید، لپ‌تاپ باید به اینترنت متصل باشد. درخواست‌های قبلی روی سرور باقی می‌مانند.</p><button class="btn" id="desktopPrintQueueRefresh">تلاش دوباره</button></section>';
      document.getElementById('desktopPrintQueueRefresh').onclick = renderDesktopPrintQueue;
      return;
    }
    const supabase = await core().getSupabaseClient();
    const jobs = await core().listQueuedPrintJobs(supabase, context().deviceId);
    if (!jobs.length) {
      host.innerHTML = '<section class="panel"><div class="section-head"><h3>صف چاپ رسیدهای موبایل</h3><button class="btn" id="desktopPrintQueueRefresh">بروزرسانی</button></div><p class="desktop-muted">درخواست چاپی در صف این لپ‌تاپ نیست.</p></section>';
      document.getElementById('desktopPrintQueueRefresh').onclick = renderDesktopPrintQueue;
      return;
    }
    host.innerHTML = '<section class="panel"><div class="section-head"><h3>صف چاپ رسیدهای موبایل</h3><button class="btn" id="desktopPrintQueueRefresh">بروزرسانی</button></div><p class="desktop-muted">هر درخواست فقط پس از انتخاب شما چاپ می‌شود. پس از بسته‌شدن پنجره چاپ، نتیجه را تأیید کنید تا از چاپ تکراری جلوگیری شود.</p><div class="table-wrap"><table class="table"><thead><tr><th>شماره/شناسه</th><th>نوع</th><th>کاغذ</th><th>زمان درخواست</th><th>اقدام</th></tr></thead><tbody>' +
      jobs.map(job => {
        const token = core().getStoredPrintClaimToken(job.id, context().deviceId);
        const action = job.status === 'print_started'
          ? (token ? '<button class="btn soft" data-print-resolve="' + esc(job.id) + '">ثبت نتیجه چاپ</button>' : '<span class="desktop-muted">نیازمند بررسی</span>')
          : job.status === 'claimed'
            ? (token ? '<button class="btn primary" data-print-job="' + esc(job.id) + '">ادامه چاپ</button>' : '<span class="desktop-muted">نیازمند بررسی</span>')
            : '<button class="btn primary" data-print-job="' + esc(job.id) + '">چاپ رسید</button>';
        return '<tr><td>' + esc(job.payload?.meta?.invoiceNumber || job.invoice_id) + '</td><td>' + esc(job.payload?.kind || 'فاکتور') + '</td><td>' + money(job.paper_width_mm) + ' mm</td><td>' + esc(new Date(job.created_at).toLocaleString('fa-IR')) + '</td><td>' + action + '</td></tr>';
      }).join('') +
      '</tbody></table></div></section>';
    document.getElementById('desktopPrintQueueRefresh').onclick = renderDesktopPrintQueue;
    host.querySelectorAll('[data-print-job]').forEach(button => {
      button.onclick = () => printQueuedDesktopJob(button.dataset.printJob);
    });
    host.querySelectorAll('[data-print-resolve]').forEach(button => {
      button.onclick = () => resolveStartedDesktopPrintJob(button.dataset.printResolve);
    });
  } catch (error) {
    console.error('Desktop print queue load failed:', error);
    host.innerHTML = '<section class="panel"><h3>صف چاپ در دسترس نیست</h3><p class="desktop-muted">' + esc(error.message || 'خطای نامشخص') + '</p><button class="btn" id="desktopPrintQueueRefresh">تلاش دوباره</button></section>';
    document.getElementById('desktopPrintQueueRefresh').onclick = renderDesktopPrintQueue;
  } finally {
    desktopPrintQueueBusy = false;
  }
}

async function resolveStartedDesktopPrintJob(jobId) {
  const targetDeviceId = context()?.deviceId;
  const token = core().getStoredPrintClaimToken(jobId, targetDeviceId);
  if (!token) return notice('شناسهٔ امن این درخواست روی این لپ‌تاپ موجود نیست؛ برای جلوگیری از چاپ تکراری، آن را خودکار ادامه نمی‌دهیم.');
  try {
    const supabase = await core().getSupabaseClient();
    const printed = window.confirm('این درخواست قبلاً وارد مرحله چاپ شده است. آیا رسید واقعاً از چاپگر خارج شد؟ اگر مطمئن نیستید «لغو» را بزنید و دستگاه را بررسی کنید.');
    await core().finishClaimedPrintJob(
      supabase, jobId, targetDeviceId, token,
      printed ? 'printed' : 'failed',
      printed ? null : 'نتیجه چاپ پس از قطع یا بسته‌شدن برنامه تأیید نشد.'
    );
    notice(printed ? 'نتیجه چاپ ثبت شد.' : 'درخواست ناموفق علامت‌گذاری شد؛ چاپ خودکار تکرار نمی‌شود.');
  } catch (error) {
    notice('ثبت نتیجه چاپ انجام نشد: ' + (error.message || 'خطای نامشخص'));
  } finally {
    await renderDesktopPrintQueue();
  }
}

async function printQueuedDesktopJob(jobId) {
  if (!navigator.onLine) return notice('برای دریافت و ثبت وضعیت چاپ، اینترنت لپ‌تاپ لازم است.');
  const targetDeviceId = context()?.deviceId;
  let claim = null;
  try {
    const supabase = await core().getSupabaseClient();
    claim = await core().claimQueuedPrintJob(supabase, jobId, targetDeviceId);
    if (!claim) throw new Error('درخواست چاپ دیگر در صف نیست.');
    await core().startClaimedPrintJob(supabase, jobId, targetDeviceId, claim.claim_token);
    const area = document.getElementById('desktopPrintArea') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'desktopPrintArea' }));
    area.innerHTML = core().renderInvoiceReceipt({
      ...claim.payload,
      widthMm: claim.paper_width_mm
    });
    window.print();
    const confirmed = window.confirm('آیا رسید از چاپگر خارج شد و چاپ آن موفق بود؟');
    await core().finishClaimedPrintJob(
      supabase, jobId, targetDeviceId, claim.claim_token,
      confirmed ? 'printed' : 'failed',
      confirmed ? null : 'کاربر چاپ موفق را تأیید نکرد؛ برای جلوگیری از چاپ تکراری، این درخواست خودکار تکرار نمی‌شود.'
    );
    notice(confirmed ? 'چاپ به‌عنوان موفق ثبت شد.' : 'این درخواست ناموفق علامت‌گذاری شد؛ برای چاپ دوباره درخواست جدید بسازید.');
  } catch (error) {
    console.error('Desktop print job failed:', error);
    if (claim?.claim_token) {
      try {
        const supabase = await core().getSupabaseClient();
        await core().finishClaimedPrintJob(supabase, jobId, targetDeviceId, claim.claim_token, 'failed', error.message || 'print_failed');
      } catch (finishError) {
        console.warn('Print failure status remains unresolved; no automatic retry is attempted:', finishError);
      }
    }
    notice('چاپ انجام نشد: ' + (error.message || 'خطای نامشخص'));
  } finally {
    await renderDesktopPrintQueue();
  }
}

async function renderDesktopInvoiceRegister() {
  const host=document.getElementById('desktopPageContent');
  try {
    const [invoices,itemRecords]=await Promise.all([
      core().listLocalInvoices(context(),{includeDeleted:false}),
      core().listLocalEntities({storeId:context().storeId,entityTable:'invoice_items'})
    ]);
    const itemsByInvoice=new Map();
    itemRecords.forEach(function(record){
      const item=record.payload||{};
      const key=String(item.invoice_id||'');
      if(!itemsByInvoice.has(key))itemsByInvoice.set(key,[]);
      itemsByInvoice.get(key).push(item);
    });
    const kindLabel={sale:'فروش',purchase:'خرید',sale_return:'برگشت از فروش',purchase_return:'برگشت از خرید'};
    const statusLabel={draft:'پیش‌نویس؛ نیازمند نهایی‌سازی',posted:'نهایی‌شده',partially_paid:'بخشی تسویه‌شده',settled:'تسویه‌شده',cancelled:'لغوشده'};
    const rows=invoices.slice().sort(function(a,b){return String(b.issued_at||'').localeCompare(String(a.issued_at||''));});
    host.innerHTML='<div class="desktop-toolbar"><span class="desktop-muted">همه فاکتورها، شامل موارد ذخیره‌شده و منتظر نهایی‌سازی</span><button class="btn" id="desktopInvoiceRegisterRefresh">بروزرسانی</button></div><section class="desktop-invoice-panel"><div style="overflow:auto"><table class="table"><thead><tr><th>نوع</th><th>شماره</th><th>تاریخ</th><th>طرف حساب</th><th>اقلام</th><th>مبلغ (تومان)</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody id="desktopInvoiceRegisterRows"></tbody></table></div><p class="desktop-muted">فاکتورهای پیش‌نویس تا زمان نهایی‌شدن، موجودی انبار را تغییر نمی‌دهند و در برگشت از فروش قابل انتخاب نیستند.</p></section>';
    const draw=function(){
      const body=document.getElementById('desktopInvoiceRegisterRows');
      if(!body)return;
      body.innerHTML=rows.length?rows.map(function(invoice){
        const invoiceItems=itemsByInvoice.get(String(invoice.id))||[];
        const names=invoiceItems.map(function(item){return esc(item.product_name_snapshot)+' × '+money(item.quantity);}).join('، ')||'اقلام در دسترس نیست';
        const pending=invoice.status==='draft'||invoice.pendingSync;
        const action=pending?'<button class="btn primary" data-retry-invoice="'+esc(invoice.id)+'">تلاش مجدد برای نهایی‌سازی</button>':'—';
        const queuedPayments=invoice.localPaymentSummary||{};
        const queuedPaymentParts=[];
        if(queuedPayments.queuedClearedToman>0)queuedPaymentParts.push('پرداخت '+money(queuedPayments.queuedClearedToman));
        if(queuedPayments.queuedChequeToman>0)queuedPaymentParts.push('چک '+money(queuedPayments.queuedChequeToman));
        const paymentQueueLabel=queuedPaymentParts.length?' · '+queuedPaymentParts.join('، ')+' در صف ثبت':'';
        const balance=invoice.localPaymentBalance||{};
        const balanceParts=[];
        if(balance.confirmedClearedToman>0)balanceParts.push('پرداخت قطعی '+money(balance.confirmedClearedToman));
        const hasPaymentActivity=balance.confirmedClearedToman>0||balance.queuedClearedToman>0||balance.pendingChequeToman>0||balance.queuedChequeToman>0;
        if(balance.totalToman!==null&&balance.totalToman!==undefined&&(invoice.status!=='draft'||invoice.locallyPosted||hasPaymentActivity)){
          balanceParts.push('مانده قطعی '+money(balance.confirmedRemainingToman));
          if(balance.queuedClearedToman>0)balanceParts.push('مانده پس از ثبت صف '+money(balance.projectedRemainingToman));
        }
        if(balance.pendingChequeToman>0)balanceParts.push('چک وصول‌نشده '+money(balance.pendingChequeToman));
        const paymentBalanceLabel=balanceParts.length?' · '+balanceParts.join('، '):'';
        const status=(statusLabel[invoice.status]||esc(invoice.status||'نامشخص'))+(invoice.pendingSync?' · در صف همگام‌سازی':'')+paymentQueueLabel+paymentBalanceLabel;
        return '<tr><td>'+esc(kindLabel[invoice.invoice_kind]||invoice.invoice_kind)+'</td><td>'+esc(invoice.internal_number||invoice.external_number||invoice.id)+'</td><td>'+new Date(invoice.issued_at).toLocaleDateString('fa-IR')+'</td><td>'+esc(invoice.counterparty_name_snapshot||'مشتری گذری')+'</td><td>'+names+'</td><td>'+money(invoice.total_toman)+'</td><td>'+esc(status)+'</td><td>'+action+'</td></tr>';
      }).join(''):'<tr><td colspan="8">هنوز فاکتوری ثبت نشده است.</td></tr>';
      body.querySelectorAll('[data-retry-invoice]').forEach(function(button){
        button.onclick=async function(){
          button.disabled=true;
          button.textContent='در حال بررسی…';
          try{
            const result=await core().postInvoiceDraft(context(),button.dataset.retryInvoice);
            if(result.status==='posted'){
              try{await core().syncNow(context());}catch(syncError){console.warn('Invoice posted; final refresh deferred',syncError);}
              notice('فاکتور نهایی شد و گردش انبار بروزرسانی شد.');
            }else if(result.status==='awaiting_manager'){
              notice('فاکتور در انتظار تأیید مدیر است.');
            }else{
              notice('فاکتور هنوز نهایی نشده است؛ اتصال و صف همگام‌سازی را بررسی می‌کنیم.');
            }
            await renderDesktopInvoiceRegister();
          }catch(error){
            console.error('Invoice finalization retry failed',error);
            const reason=error.cause?.message||error.message||'خطای نامشخص';
            notice('نهایی‌سازی انجام نشد: '+reason+(error.code?' ('+error.code+')':''));
            button.disabled=false;
            button.textContent='تلاش مجدد برای نهایی‌سازی';
          }
        };
      });
    };
    document.getElementById('desktopInvoiceRegisterRefresh').onclick=renderDesktopInvoiceRegister;
    draw();
  }catch(error){host.innerHTML='<section class="panel">دریافت فهرست فاکتورها انجام نشد: '+esc(error.message)+'</section>';}
}

async function renderDesktopReturnPage(kind) {
  const host=document.getElementById('desktopPageContent');
  if(!['owner','admin','manager'].includes(context().role)){
    host.innerHTML='<section class="panel">دسترسی ثبت برگشت برای نقش فعلی مجاز نیست.</section>';return;
  }
  try{
    const originalKind=kind==='sale_return'?'sale':'purchase';
    const invoices=await core().listLocalInvoices(context());
    const originals=invoices.filter(function(invoice){return invoice.invoice_kind===originalKind&&['posted','partially_paid','settled'].includes(invoice.status)&&!invoice.deleted;});
    desktopReturnState={kind,originalKind,invoices,originals,selected:null,originalItems:[],originalForCalculation:null,previousReturns:[]};
    host.innerHTML=[
      '<div class="desktop-toolbar"><span class="desktop-muted">'+(kind==='sale_return'?'برگشت از فروش':'برگشت از خرید')+'</span><button class="btn" id="desktopReturnBack">بازگشت</button></div>',
      '<section class="desktop-invoice-panel">',
      '<div class="desktop-form"><div class="desktop-field full"><label>فاکتور اصلی</label><select id="desktopReturnOriginal"><option value="">انتخاب فاکتور اصلی</option>'+originals.map(function(invoice){return '<option value="'+esc(invoice.id)+'">'+esc(invoice.internal_number||invoice.external_number||invoice.id)+' · '+esc(invoice.counterparty_name_snapshot||'طرف حساب')+' · '+money(invoice.total_toman)+' تومان</option>';}).join('')+'</select></div>',
      '<div class="desktop-field"><label>تاریخ برگشت شمسی</label><input id="desktopReturnDate" value="'+new Date().toLocaleDateString('fa-IR')+'"></div>',
      '<div class="desktop-field"><label>توضیحات</label><input id="desktopReturnNotes"></div></div>',
      '<div id="desktopReturnItems" class="mt-3"><div class="desktop-empty">ابتدا فاکتور اصلی را انتخاب کنید.</div></div>',
      '<p class="desktop-muted">ثبت برگشت، موجودی و مبلغ برگشت را ثبت می‌کند. بازپرداخت نقدی یا دریافت وجه از تأمین‌کننده، سند پرداخت جداگانه است.</p>',
      '<div class="desktop-actions"><button class="btn primary" id="desktopReturnSave" disabled>ثبت فاکتور</button><button class="btn" id="desktopReturnSavePrint" disabled>ثبت و چاپ فاکتور</button></div>',
      '</section>'
    ].join('');
    document.getElementById('desktopReturnBack').onclick=function(){desktopSetPage('گزارش فروش');};
    document.getElementById('desktopReturnOriginal').onchange=function(){loadDesktopReturnOriginal(kind,this.value);};
    document.getElementById('desktopReturnSave').onclick=function(){saveDesktopReturn(kind,false);};
    document.getElementById('desktopReturnSavePrint').onclick=function(){saveDesktopReturn(kind,true);};
  }catch(error){host.innerHTML='<section class="panel">آماده‌سازی برگشت انجام نشد: '+esc(error.message)+'</section>';}
}
async function loadDesktopReturnOriginal(kind,invoiceId) {
  const state=desktopReturnState;
  const host=document.getElementById('desktopReturnItems');
  if(!state||!invoiceId){host.innerHTML='<div class="desktop-empty">ابتدا فاکتور اصلی را انتخاب کنید.</div>';return;}
  try{
    const header=state.originals.find(function(invoice){return String(invoice.id)===String(invoiceId);});
    const records=await core().listLocalEntities({storeId:context().storeId,entityTable:'invoice_items'});
    const items=records.map(function(record){return record.payload;}).filter(function(item){return String(item.invoice_id)===String(invoiceId);});
    items.sort(function(a,b){
      const ai=Number.isInteger(a.line_index)?a.line_index:Number.MAX_SAFE_INTEGER;
      const bi=Number.isInteger(b.line_index)?b.line_index:Number.MAX_SAFE_INTEGER;
      return ai-bi||String(a.created_at||'').localeCompare(String(b.created_at||''))||String(a.id).localeCompare(String(b.id));
    });
    if(!header||!items.length)throw new Error('original_invoice_items_not_available');
    if(new Set(items.map(function(item){return item.product_id;})).size!==items.length)throw new Error('duplicate_product_lines_return_not_supported');
    if(items.some(function(item){return !Number.isSafeInteger(Number(item.line_total_toman))||!Number.isSafeInteger(Number(item.unit_price_toman));}))throw new Error('original_invoice_snapshots_incomplete');
    const discountShares=Number(header.discount_toman||0)>0?core().allocateProportionally(Number(header.discount_toman),items.map(function(item){return Number(item.line_total_toman);})):items.map(function(){return 0;});
    if(items.some(function(item){return item.cost_amount_toman==null;}))throw new Error('original_cost_snapshot_missing');
    const originalForCalculation={
      id:header.id,type:header.invoice_kind,total:Number(header.total_toman),
      items:items.map(function(item,index){return {
        productId:item.product_id,productNameSnapshot:item.product_name_snapshot,
        quantity:Number(item.quantity),finalAmount:Number(item.line_total_toman)-discountShares[index],
        costAmountSnapshot:Number(item.cost_amount_toman)
      };})
    };
    const invoices=await core().listLocalInvoices(context());
    const returnHeaders=invoices.filter(function(invoice){return invoice.original_invoice_id===header.id&&['posted','partially_paid','settled'].includes(invoice.status);});
    const previousReturns=[];
    for(const returned of returnHeaders){
      const returnItems=records.map(function(record){return record.payload;}).filter(function(item){return String(item.invoice_id)===String(returned.id);});
      previousReturns.push({items:returnItems.map(function(item){
        let lineIndex=Number.isInteger(item.line_index)?item.line_index:items.findIndex(function(original){return original.product_id===item.product_id;});
        if(lineIndex<0||lineIndex>=items.length)throw new Error('previous_return_line_not_in_original');
        return {lineIndex,quantity:Number(item.quantity),amount:Number(item.line_total_toman),costAmount:Number(item.cost_amount_toman||0)};
      })});
    }
    state.selected=header;state.originalItems=items;state.originalForCalculation=originalForCalculation;state.previousReturns=previousReturns;
    const returnedQty=new Map();
    previousReturns.forEach(function(entry){entry.items.forEach(function(item){returnedQty.set(item.lineIndex,(returnedQty.get(item.lineIndex)||0)+item.quantity);});});
    host.innerHTML='<table><thead><tr><th>کالا</th><th>تعداد اصلی</th><th>برگشت قبلی</th><th>تعداد برگشتی جدید</th><th>مبلغ خالص اصلی</th></tr></thead><tbody>'+items.map(function(item,index){
      return '<tr><td>'+esc(item.product_name_snapshot)+'</td><td>'+money(item.quantity)+'</td><td>'+money(returnedQty.get(index)||0)+'</td><td><input data-return-qty="'+index+'" inputmode="decimal" value="0" style="width:100px"></td><td>'+money(originalForCalculation.items[index].finalAmount)+'</td></tr>';
    }).join('')+'</tbody></table>';
    document.querySelectorAll('[data-return-qty]').forEach(function(input){input.addEventListener('input',function(){const ready=Array.from(document.querySelectorAll('[data-return-qty]')).some(function(el){return Number(el.value)>0;});document.getElementById('desktopReturnSave').disabled=!ready;document.getElementById('desktopReturnSavePrint').disabled=!ready;});});
  }catch(error){state.selected=null;host.innerHTML='<div class="desktop-empty">فاکتور اصلی برای برگشت آماده نیست: '+esc(error.message)+'</div>';notice(error.message);}
}
async function saveDesktopReturn(kind,shouldPrint) {
  const state=desktopReturnState;
  if(!state?.selected||!state.originalForCalculation)return notice('فاکتور اصلی را انتخاب کنید.');
  try{
    const returnItems=Array.from(document.querySelectorAll('[data-return-qty]')).map(function(input){return {lineIndex:Number(input.dataset.returnQty),quantity:Number(input.value||0)};}).filter(function(item){return item.quantity>0;});
    if(!returnItems.length)return notice('تعداد برگشتی را وارد کنید.');
    const calculation=core().calculateReturn({originalInvoice:state.originalForCalculation,returnItems,previousReturns:state.previousReturns});
    const issuedAt=desktopInvoiceDateIso(document.getElementById('desktopReturnDate').value);
    const draft=await core().createInvoiceDraft(context(),{
      invoiceKind:calculation.type,calculation,
      originalInvoice:{...state.selected,items:state.originalItems},
      items:state.originalItems,issuedAt,
      counterpartyName:state.selected.counterparty_name_snapshot||'',
      supplierId:state.selected.supplier_id||null,
      notes:document.getElementById('desktopReturnNotes').value.trim()
    });
    let posting;
    try{posting=await core().postInvoiceDraft(context(),draft.invoiceId);}
    catch(error){console.warn('Return draft queued; posting will retry:',error);posting={status:'queued'};}
    if(shouldPrint)printDesktopReturn(kind,calculation,state.selected,state.originalItems);
    await renderDesktopReturnPage(kind);
    notice(posting.status==='posted'?'برگشت ثبت و موجودی اصلاح شد. بازپرداخت جداگانه ثبت می‌شود.':'برگشت در صف نهایی‌سازی مدیر یا همگام‌سازی قرار گرفت.');
  }catch(error){notice('ثبت برگشت انجام نشد: '+error.message);}
}
function printDesktopReturn(kind,calculation,original,originalItems) {
  let area=document.getElementById('desktopPrintArea');
  if(!area){area=document.createElement('div');area.id='desktopPrintArea';document.body.appendChild(area);}
  const rows=calculation.lines.map(function(line){
    return '<tr><td>'+esc(line.productNameSnapshot)+'</td><td>'+money(line.quantity)+'</td><td>'+money(line.amount)+'</td></tr>';
  }).join('');
  area.innerHTML='<h2>حساب من ۲۱</h2><h3>'+(kind==='sale_return'?'برگشت از فروش':'برگشت از خرید')+'</h3><p>فاکتور اصلی: '+esc(original.internal_number||original.external_number||original.id)+'</p><p>طرف حساب: '+esc(original.counterparty_name_snapshot||'—')+'</p><table style="width:100%;border-collapse:collapse" border="1"><thead><tr><th>کالا</th><th>تعداد برگشتی</th><th>مبلغ برگشت</th></tr></thead><tbody>'+rows+'</tbody></table><h3>جمع برگشت: '+money(calculation.total)+' تومان</h3><p>بازپرداخت یا دریافت وجه، سند جداگانه است.</p>';
  window.print();
}

async function renderDesktopSuppliers() {
  const host=document.getElementById('desktopPageContent');
  try {
    const rows=await core().listSuppliers(context());
    host.innerHTML='<div class="desktop-toolbar"><input id="desktopSupplierSearch" placeholder="جستجوی نام یا شماره تماس..."><button class="btn primary" id="desktopAddSupplier">＋ افزودن تأمین‌کننده</button></div><div class="panel"><table class="table"><thead><tr><th>نام تأمین‌کننده</th><th>تلفن</th><th>نشانی</th><th>وضعیت همگام‌سازی</th><th>عملیات</th></tr></thead><tbody id="desktopSupplierRows"></tbody></table><p class="desktop-muted">مشتریان خرده‌فروشی به‌عنوان حساب دائمی ثبت نمی‌شوند؛ این بخش برای تأمین‌کنندگان است.</p></div>';
    const draw=function(){
      const q=(document.getElementById('desktopSupplierSearch').value||'').trim().toLocaleLowerCase('fa');
      const list=rows.filter(function(r){return !q||[r.name,r.phone,r.address].some(function(v){return String(v||'').toLocaleLowerCase('fa').includes(q);});});
      document.getElementById('desktopSupplierRows').innerHTML=list.length?list.map(function(r){
        return '<tr><td>'+esc(r.name)+'</td><td>'+esc(r.phone||'—')+'</td><td>'+esc(r.address||'—')+'</td><td>'+(r.pendingSync?'در صف ارسال':'ذخیره‌شده')+'</td><td><button class="btn" data-edit-supplier="'+esc(r.id)+'">ویرایش</button> <button class="btn" data-archive-supplier="'+esc(r.id)+'">بایگانی</button></td></tr>';
      }).join(''):'<tr><td colspan="5">تأمین‌کننده‌ای ثبت نشده است.</td></tr>';
      document.querySelectorAll('[data-edit-supplier]').forEach(function(b){b.onclick=function(){openDesktopSupplierEditor(b.getAttribute('data-edit-supplier'),rows);};});
      document.querySelectorAll('[data-archive-supplier]').forEach(function(b){b.onclick=function(){archiveDesktopSupplier(b.getAttribute('data-archive-supplier'));};});
    };
    document.getElementById('desktopSupplierSearch').addEventListener('input',draw);
    document.getElementById('desktopAddSupplier').onclick=function(){openDesktopSupplierEditor(null,rows);};
    draw();
  } catch(error) { host.innerHTML='<section class="panel">دریافت تأمین‌کنندگان انجام نشد: '+esc(error.message)+'</section>'; }
}
function openDesktopSupplierEditor(id,rows) {
  const row=id?rows.find(function(r){return r.id===id;}):null;
  openDesktopLiveForm('تأمین‌کننده',[
    ['نام','name',row?row.name:''],
    ['شماره تماس','phone',row?row.phone||'':''],
    ['نشانی','address',row?row.address||'':''],
    ['توضیحات','notes',row?row.notes||'':'']
  ],function(values){return saveDesktopSupplier(id,values);});
}
async function saveDesktopSupplier(id,values) {
  try {
    await core().saveSupplier(context(),{name:values.name,phone:values.phone,address:values.address,notes:values.notes},{id:id||undefined});
    await syncDesktopIfOnline();
    await renderDesktopSuppliers();
  } catch(error) { notice('ذخیره تأمین‌کننده انجام نشد: '+error.message); }
}
async function archiveDesktopSupplier(id) {
  if(!confirm('تأمین‌کننده بایگانی شود؟ سوابق فاکتورهای قبلی حفظ می‌شوند.'))return;
  try { await core().archiveSupplier(context(),id); await syncDesktopIfOnline(); await renderDesktopSuppliers(); }
  catch(error) { notice('بایگانی تأمین‌کننده انجام نشد: '+error.message); }
}

async function renderDesktopExpenses() {
  const host=document.getElementById('desktopPageContent');
  try {
    const rows=await core().listStoreExpenses(context());
    const commands=await core().listLocalEntities({storeId:context().storeId,entityTable:'independent_payment_commands'});
    host.innerHTML='<div class="desktop-toolbar"><input id="desktopExpenseSearch" placeholder="جستجوی عنوان یا دسته هزینه..."><button class="btn primary" id="desktopAddExpense">＋ ثبت هزینه جدید</button></div><div class="panel"><table class="table"><thead><tr><th>عنوان</th><th>دسته</th><th>تاریخ</th><th>مبلغ (تومان)</th><th>وضعیت پرداخت</th><th>عملیات</th></tr></thead><tbody id="desktopExpenseRows"></tbody></table><p class="desktop-muted">ثبت هزینه فقط تعهد را ثبت می‌کند؛ خروج وجه نقد تنها با ثبت سند پرداخت واقعی انجام می‌شود.</p></div>';
    const draw=function(){
      const q=(document.getElementById('desktopExpenseSearch').value||'').trim().toLocaleLowerCase('fa');
      const list=rows.filter(function(r){return !q||[r.title,r.category].some(function(v){return String(v||'').toLocaleLowerCase('fa').includes(q);});});
      document.getElementById('desktopExpenseRows').innerHTML=list.length?list.map(function(r){
        const queued=commands.some(function(cmd){return cmd.payload&&cmd.payload.target_type==='store_expense'&&cmd.payload.target_id===r.id;});
        const state=r.payment_id?'سند پرداخت ثبت شده':queued?'در صف ثبت پرداخت':'پرداخت‌نشده';
        const actions=r.payment_id?'—':'<button class="btn" data-pay-expense="'+esc(r.id)+'">تسویه هزینه</button> <button class="btn" data-edit-expense="'+esc(r.id)+'">ویرایش</button> <button class="btn" data-delete-expense="'+esc(r.id)+'">حذف</button>';
        return '<tr><td>'+esc(r.title)+'</td><td>'+esc(r.category||'—')+'</td><td>'+new Date(r.incurred_at).toLocaleDateString('fa-IR')+'</td><td>'+money(r.amount_toman)+'</td><td>'+state+'</td><td>'+actions+'</td></tr>';
      }).join(''):'<tr><td colspan="6">هزینه‌ای ثبت نشده است.</td></tr>';
      document.querySelectorAll('[data-pay-expense]').forEach(function(b){b.onclick=function(){openDesktopExpensePayment(b.getAttribute('data-pay-expense'),rows);};});
      document.querySelectorAll('[data-edit-expense]').forEach(function(b){b.onclick=function(){openDesktopExpenseEditor(b.getAttribute('data-edit-expense'),rows);};});
      document.querySelectorAll('[data-delete-expense]').forEach(function(b){b.onclick=function(){archiveDesktopExpense(b.getAttribute('data-delete-expense'));};});
    };
    document.getElementById('desktopExpenseSearch').addEventListener('input',draw);
    document.getElementById('desktopAddExpense').onclick=function(){openDesktopExpenseEditor(null,rows);};
    draw();
  } catch(error) { host.innerHTML='<section class="panel">دریافت هزینه‌ها انجام نشد: '+esc(error.message)+'</section>'; }
}
function openDesktopLiveForm(title,fields,onSave) {
  let overlay=document.getElementById('desktopLiveFormOverlay');
  if(!overlay){
    overlay=document.createElement('div');overlay.id='desktopLiveFormOverlay';overlay.className='overlay';
    overlay.innerHTML='<div class="dialog" style="width:min(620px,100%);max-height:90vh;overflow:auto"><div class="dialog-head"><h3 id="desktopLiveFormTitle"></h3><button class="close" id="desktopLiveFormClose">✕</button></div><div id="desktopLiveFormBody"></div></div>';
    overlay.addEventListener('click',function(e){if(e.target===overlay)overlay.classList.remove('show');});
    document.body.appendChild(overlay);
    document.getElementById('desktopLiveFormClose').onclick=function(){overlay.classList.remove('show');};
  }
  document.getElementById('desktopLiveFormTitle').textContent=title;
  document.getElementById('desktopLiveFormBody').innerHTML=fields.map(function(field){
    const control=Array.isArray(field[3])
      ? '<select id="desktopLiveForm_'+esc(field[1])+'">'+field[3].map(function(option){return '<option value="'+esc(option[0])+'" '+(option[0]===field[2]?'selected':'')+'>'+esc(option[1])+'</option>';}).join('')+'</select>'
      : '<input type="'+esc(field[4]||'text')+'" id="desktopLiveForm_'+esc(field[1])+'" value="'+esc(field[2])+'" '+(field[4]==='password'?'maxlength="4" inputmode="numeric" autocomplete="off"':'')+'>';
    return '<div class="desktop-field" style="margin:10px 0"><label>'+esc(field[0])+'</label>'+control+'</div>';
  }).join('')+'<div class="desktop-actions"><button class="btn primary" id="desktopLiveFormSave">ذخیره</button><button class="btn" id="desktopLiveFormCancel">انصراف</button></div>';
  document.getElementById('desktopLiveFormSave').onclick=async function(){
    const values={};fields.forEach(function(field){values[field[1]]=document.getElementById('desktopLiveForm_'+field[1]).value.trim();});
    await onSave(values);overlay.classList.remove('show');
  };
  document.getElementById('desktopLiveFormCancel').onclick=function(){overlay.classList.remove('show');};
  overlay.classList.add('show');
}
function openDesktopExpenseEditor(id,rows) {
  const row=id?rows.find(function(r){return r.id===id;}):null;
  const date=row?new Date(row.incurred_at).toLocaleDateString('fa-IR').replace(/-/g,'/'):'';
  const fields=[
    ['عنوان هزینه','title',row?row.title:''],
    ['دسته‌بندی','category',row?row.category||'':''],
    ['مبلغ به تومان','amount',row?row.amount_toman:''],
    ['تاریخ شمسی','date',date],
    ['توضیحات','notes',row?row.notes||'':'']
  ];
  openDesktopLiveForm('ثبت تعهد هزینه',fields,function(values){return saveDesktopExpense(id,values);});
}
async function saveDesktopExpense(id,values) {
  try {
    const date=core().jalaliToGregorian(values.date);
    const incurredAt=new Date(date.iso+'T12:00:00.000Z').toISOString();
    await core().saveStoreExpense(context(),{title:values.title,category:values.category,amountToman:values.amount,incurredAt:incurredAt,notes:values.notes},{id:id||undefined});
    await syncDesktopIfOnline();await renderDesktopExpenses();
  } catch(error) { notice('ثبت هزینه انجام نشد: '+error.message); }
}
async function archiveDesktopExpense(id) {
  if(!confirm('هزینه حذف شود؟ اگر پرداختی برای آن ثبت شده باشد، حذف مستقیم مجاز نیست.'))return;
  try { await core().archiveStoreExpense(context(),id);await syncDesktopIfOnline();await renderDesktopExpenses(); }
  catch(error) { notice('حذف هزینه انجام نشد: '+error.message); }
}
function openDesktopExpensePayment(id,rows) {
  const expense=rows.find(function(r){return r.id===id;});if(!expense)return;
  const fields=[
    ['مبلغ تسویه کامل (تومان)','amount',expense.amount_toman],
    ['روش پرداخت','method','cash',[['cash','نقدی'],['card','کارت'],['transfer','حواله'],['cheque','چک']]],
    ['تاریخ پرداخت شمسی','date',new Date().toLocaleDateString('fa-IR').replace(/-/g,'/') ],
    ['سررسید چک (در صورت انتخاب cheque)','due','']
  ];
  openDesktopLiveForm('ثبت سند پرداخت واقعی هزینه',fields,async function(values){
    try{
      const paid=core().jalaliToGregorian(values.date);
      const input={targetType:'store_expense',targetId:id,amount:values.amount,method:values.method,paidAt:new Date(paid.iso+'T12:00:00.000Z').toISOString()};
      if(values.method==='cheque')input.checkDueDate=core().jalaliToGregorian(values.due).iso;
      await core().recordIndependentPayment(context(),input);
      await syncDesktopIfOnline();await renderDesktopExpenses();
    }catch(error){notice('ثبت پرداخت هزینه انجام نشد: '+error.message);}
  });
}
async function syncDesktopIfOnline() {
  if(navigator.onLine){try{return await core().syncNow(context());}catch(error){console.warn('Desktop sync deferred; local queue preserved',error);}}
  return null;
}


async function renderDesktopStaff() {
  const host=document.getElementById('desktopPageContent');
  if(!['owner','admin','manager'].includes(context().role)){
    host.innerHTML='<section class="panel">نمایش اطلاعات حقوق و دستمزد برای نقش فعلی مجاز نیست.</section>';return;
  }
  try {
    const staff=await core().listStaff(context());
    let report=[];
    try { report=await core().loadStaffPositionReport(context()); }
    catch(error) { console.warn('Staff position report unavailable for this role or while offline:',error); }
    const reportById=new Map(report.map(function(row){return [row.staff_id,row];}));
    const reportSourceNote=report.some(function(row){return row.report_source==='local_device';})?'<p class="desktop-muted">گزارش در حالت آفلاین از اطلاعات همین دستگاه محاسبه شده است؛ اطلاعات دستگاه دیگر پس از همگام‌سازی اضافه می‌شود.</p>':'';
    host.innerHTML='<div class="desktop-toolbar"><input id="desktopStaffSearch" placeholder="جستجوی نام، سمت یا تلفن..."><button class="btn primary" id="desktopAddStaff">＋ افزودن کارمند</button></div><div class="panel"><table class="table"><thead><tr><th>نام</th><th>سمت</th><th>حقوق و مزایا</th><th>پرداخت قطعی</th><th>مانده طلب</th><th>چک در انتظار</th><th>هزینه شخصی</th><th>عملیات</th></tr></thead><tbody id="desktopStaffRows"></tbody></table><p class="desktop-muted">تعهد حقوق، پرداخت واقعی و هزینه شخصی کارکنان سه ثبت مستقل هستند. پرداخت چک تا زمان وصول، پرداخت قطعی نیست. گردش‌ها append-only هستند و حذف مستقیم ندارند.</p>'+reportSourceNote+'</div>';
    const draw=function(){
      const q=(document.getElementById('desktopStaffSearch').value||'').trim().toLocaleLowerCase('fa');
      const list=staff.filter(function(s){return !q||[s.name,s.phone,s.role_title].some(function(v){return String(v||'').toLocaleLowerCase('fa').includes(q);});});
      document.getElementById('desktopStaffRows').innerHTML=list.length?list.map(function(s){
        const r=reportById.get(s.id)||{};
        const actions='<button class="btn" data-staff-edit="'+esc(s.id)+'">ویرایش</button> <button class="btn" data-staff-payroll="'+esc(s.id)+'">ثبت حقوق</button> <button class="btn" data-staff-payment="'+esc(s.id)+'">ثبت پرداخت</button> <button class="btn" data-staff-personal="'+esc(s.id)+'">هزینه شخصی</button> <button class="btn" data-staff-archive="'+esc(s.id)+'">بایگانی</button>';
        return '<tr><td>'+esc(s.name)+(s.is_active?'':' · غیرفعال')+'</td><td>'+esc(s.role_title||'—')+'</td><td>'+money(r.net_obligations_toman)+'</td><td>'+money(r.cleared_payments_toman)+'</td><td>'+money(r.payable_balance_toman)+'</td><td>'+money(r.pending_cheques_toman)+'</td><td>'+money(r.personal_expenses_toman)+'</td><td>'+actions+'</td></tr>';
      }).join(''):'<tr><td colspan="8">کارمندی ثبت نشده است.</td></tr>';
      document.querySelectorAll('[data-staff-edit]').forEach(function(b){b.onclick=function(){openDesktopStaffEditor(b.getAttribute('data-staff-edit'),staff);};});
      document.querySelectorAll('[data-staff-payroll]').forEach(function(b){b.onclick=function(){openDesktopStaffTransaction(b.getAttribute('data-staff-payroll'),staff);};});
      document.querySelectorAll('[data-staff-payment]').forEach(function(b){b.onclick=function(){openDesktopStaffPayment(b.getAttribute('data-staff-payment'),staff);};});
      document.querySelectorAll('[data-staff-personal]').forEach(function(b){b.onclick=function(){openDesktopStaffPersonalExpense(b.getAttribute('data-staff-personal'),staff);};});
      document.querySelectorAll('[data-staff-archive]').forEach(function(b){b.onclick=function(){archiveDesktopStaff(b.getAttribute('data-staff-archive'));};});
    };
    document.getElementById('desktopStaffSearch').addEventListener('input',draw);
    document.getElementById('desktopAddStaff').onclick=function(){openDesktopStaffEditor(null,staff);};
    draw();
  } catch(error) { host.innerHTML='<section class="panel">دریافت کارکنان انجام نشد: '+esc(error.message)+'</section>'; }
}
function openDesktopStaffEditor(id,staff) {
  const row=id?staff.find(function(s){return s.id===id;}):null;
  openDesktopLiveForm('مشخصات کارمند',[
    ['نام و نام خانوادگی','name',row?row.name:''],
    ['شماره تماس','phone',row?row.phone||'':''],
    ['سمت','roleTitle',row?row.role_title||'':'']
  ],function(values){return saveDesktopStaff(id,values);});
}
async function saveDesktopStaff(id,values) {
  try {
    await core().saveStaff(context(),{name:values.name,phone:values.phone,roleTitle:values.roleTitle},{id:id||undefined});
    await syncDesktopIfOnline();await renderDesktopStaff();
  } catch(error) { notice('ذخیره کارمند انجام نشد: '+error.message); }
}
async function archiveDesktopStaff(id) {
  if(!confirm('کارمند غیرفعال/بایگانی شود؟ سوابق حقوق و پرداخت حذف نمی‌شوند.'))return;
  try { await core().archiveStaff(context(),id);await syncDesktopIfOnline();await renderDesktopStaff(); }
  catch(error) { notice('بایگانی کارمند انجام نشد: '+error.message); }
}
function desktopJalaliIso(value) {
  const parsed=core().jalaliToGregorian(value);
  return new Date(parsed.iso+'T12:00:00.000Z').toISOString();
}
function openDesktopStaffTransaction(staffId,staff) {
  if(!['owner','admin','manager'].includes(context().role))return notice('ثبت حقوق فقط برای مدیر یا مالک مجاز است.');
  const person=staff.find(function(s){return s.id===staffId;});if(!person)return;
  openDesktopLiveForm('ثبت تعهد حقوق یا مزایا',[
    ['نوع تعهد','entryType','salary',[['salary','حقوق'],['commission','پورسانت'],['bonus','پاداش'],['benefit','مزایا'],['deduction','کسورات']]],
    ['مبلغ (تومان)','amount',''],
    ['تاریخ شمسی','date',new Date().toLocaleDateString('fa-IR')],
    ['توضیحات','notes','']
  ],async function(values){
    try{
      await core().recordStaffTransaction(context(),{staffId:staffId,entryType:values.entryType,amount:values.amount,occurredAt:desktopJalaliIso(values.date),note:values.notes});
      await syncDesktopIfOnline();await renderDesktopStaff();
    }catch(error){notice('ثبت تعهد حقوق انجام نشد: '+error.message);}
  });
}
function openDesktopStaffPayment(staffId,staff) {
  const person=staff.find(function(s){return s.id===staffId;});if(!person)return;
  openDesktopLiveForm('ثبت پرداخت واقعی به کارمند',[
    ['مبلغ پرداختی (تومان)','amount',''],
    ['روش پرداخت','method','cash',[['cash','نقدی'],['card','کارت'],['transfer','حواله'],['cheque','چک'],['other','سایر']]],
    ['تاریخ پرداخت شمسی','date',new Date().toLocaleDateString('fa-IR')],
    ['سررسید چک (در صورت انتخاب چک)','due',''],
    ['شماره چک / مرجع','reference',''],
    ['توضیحات','notes','']
  ],async function(values){
    try{
      const input={targetType:'staff',targetId:staffId,amount:values.amount,method:values.method,paidAt:desktopJalaliIso(values.date),referenceNumber:values.reference,notes:values.notes};
      if(values.method==='cheque')input.checkDueDate=core().jalaliToGregorian(values.due).iso;
      await core().recordIndependentPayment(context(),input);
      await syncDesktopIfOnline();await renderDesktopStaff();
    }catch(error){notice('ثبت پرداخت انجام نشد: '+error.message);}
  });
}
function openDesktopStaffPersonalExpense(staffId,staff) {
  if(!['owner','admin','manager'].includes(context().role))return notice('ثبت هزینه شخصی کارکنان فقط برای مدیر یا مالک مجاز است.');
  const person=staff.find(function(s){return s.id===staffId;});if(!person)return;
  openDesktopLiveForm('ثبت هزینه شخصی کارمند (اطلاعاتی)',[
    ['عنوان','title',''],
    ['مبلغ (تومان)','amount',''],
    ['تاریخ شمسی','date',new Date().toLocaleDateString('fa-IR')],
    ['توضیحات','notes','']
  ],async function(values){
    try{
      await core().recordStaffPersonalExpense(context(),{staffId:staffId,staffNameSnapshot:person.name,title:values.title,amount:values.amount,occurredAt:desktopJalaliIso(values.date),notes:values.notes});
      await syncDesktopIfOnline();await renderDesktopStaff();
    }catch(error){notice('ثبت هزینه شخصی انجام نشد: '+error.message);}
  });
}



async function renderDesktopCategories() {
  const host=document.getElementById('desktopPageContent');
  try {
    const [categories,products]=await Promise.all([core().listProductCategories(context()),core().listProducts(context())]);
    host.innerHTML='<div class="desktop-toolbar"><span class="desktop-muted">دسته‌بندی‌ها برای مرتب‌سازی کالاهای انبار استفاده می‌شوند.</span><button class="btn primary" id="desktopAddCategory">＋ دسته‌بندی جدید</button></div><section class="panel"><table class="table"><thead><tr><th>نام دسته‌بندی</th><th>تعداد کالا</th><th>همگام‌سازی</th><th>عملیات</th></tr></thead><tbody id="desktopCategoryRows"></tbody></table></section>';
    const body=document.getElementById('desktopCategoryRows');
    body.innerHTML=categories.length?categories.map(function(category){
      const count=products.filter(function(product){return String(product.category_id||'')===String(category.id)||String(product.categoryName||'')===String(category.name);}).length;
      return '<tr><td>'+esc(category.name)+'</td><td>'+money(count)+'</td><td>'+(category.pendingSync?'در صف ارسال':'ذخیره‌شده')+'</td><td><button class="btn" data-category-edit="'+esc(category.id)+'">تغییر نام</button> <button class="btn" data-category-archive="'+esc(category.id)+'" '+(count?'disabled title="ابتدا کالاهای این دسته را جابه‌جا کنید"':'')+'>بایگانی</button></td></tr>';
    }).join(''):'<tr><td colspan="4">هنوز دسته‌بندی‌ای ثبت نشده است.</td></tr>';
    document.getElementById('desktopAddCategory').onclick=function(){openDesktopCategoryEditor(null,categories);};
    host.querySelectorAll('[data-category-edit]').forEach(function(button){button.onclick=function(){openDesktopCategoryEditor(button.dataset.categoryEdit,categories);};});
    host.querySelectorAll('[data-category-archive]').forEach(function(button){button.onclick=function(){archiveDesktopCategory(button.dataset.categoryArchive,categories,products);};});
  } catch(error) {
    host.innerHTML='<section class="panel">دریافت دسته‌بندی‌ها انجام نشد: '+esc(error.message)+'</section>';
  }
}
function openDesktopCategoryEditor(id,categories) {
  const current=id?categories.find(function(item){return String(item.id)===String(id);}):null;
  openDesktopLiveForm(current?'تغییر نام دسته‌بندی':'افزودن دسته‌بندی',[
    ['نام دسته‌بندی','name',current?current.name:'']
  ],async function(values){
    try {
      if(current)await core().renameProductCategory(context(),current.id,values.name);
      else await core().ensureProductCategory(context(),values.name);
      await syncDesktopIfOnline();
      await renderDesktopCategories();
    } catch(error) { notice('ذخیره دسته‌بندی انجام نشد: '+error.message); }
  });
}
async function archiveDesktopCategory(id,categories,products) {
  const category=categories.find(function(item){return String(item.id)===String(id);});
  if(!category)return;
  const used=products.some(function(product){return String(product.category_id||'')===String(id)||String(product.categoryName||'')===String(category.name);});
  if(used)return notice('این دسته هنوز به کالا متصل است. ابتدا کالاها را به دسته دیگری منتقل کنید.');
  if(!confirm('دسته‌بندی «'+category.name+'» بایگانی شود؟'))return;
  try {
    await core().archiveProductCategory(context(),id);
    await syncDesktopIfOnline();
    await renderDesktopCategories();
  } catch(error) { notice('بایگانی دسته‌بندی انجام نشد: '+error.message); }
}

async function renderDesktopPurchaseReport() {
  const host=document.getElementById('desktopPageContent');
  host.innerHTML='<section class="panel"><h3>گزارش خرید و برگشت از خرید</h3><p class="desktop-muted">گزارش بر اساس فاکتورهای موجود در دفتر این دستگاه است؛ وضعیت همگام‌سازی هر سند جداگانه نمایش داده می‌شود.</p><div class="desktop-toolbar"><input id="desktopPurchaseFrom" placeholder="از تاریخ شمسی · ۱۴۰۵/۰۱/۰۱"><input id="desktopPurchaseTo" placeholder="تا تاریخ شمسی · ۱۴۰۵/۱۲/۲۹"><button class="btn primary" id="desktopPurchaseRun">دریافت گزارش</button></div><div id="desktopPurchaseReportResult"></div></section>';
  document.getElementById('desktopPurchaseRun').onclick=loadDesktopPurchaseReport;
  await loadDesktopPurchaseReport();
}
async function loadDesktopPurchaseReport() {
  const result=document.getElementById('desktopPurchaseReportResult');
  if(!result)return;
  try {
    const fromValue=document.getElementById('desktopPurchaseFrom').value.trim();
    const toValue=document.getElementById('desktopPurchaseTo').value.trim();
    const from=fromValue?core().jalaliToGregorian(fromValue).iso:null;
    const to=toValue?core().jalaliToGregorian(toValue).iso:null;
    if(from&&to&&from>to)throw new Error('تاریخ شروع نباید بعد از تاریخ پایان باشد.');
    const invoices=await core().listLocalInvoices(context());
    const rows=invoices.filter(function(row){
      if(row.deleted||!['purchase','purchase_return'].includes(row.invoice_kind))return false;
      const date=String(row.issued_at||'').slice(0,10);
      return (!from||date>=from)&&(!to||date<=to);
    }).sort(function(a,b){return String(b.issued_at||'').localeCompare(String(a.issued_at||''));});
    const purchases=rows.filter(row=>row.invoice_kind==='purchase'&&['posted','partially_paid','settled'].includes(row.status));
    const returns=rows.filter(row=>row.invoice_kind==='purchase_return'&&['posted','partially_paid','settled'].includes(row.status));
    const sum=list=>list.reduce((total,row)=>total+Number(row.total_toman||0),0);
    const statusLabels={draft:'پیش‌نویس',posted:'ثبت‌شده',partially_paid:'دارای مانده',settled:'تسویه‌شده'};
    result.innerHTML='<div class="desktop-report-grid"><div class="stat"><span class="label">تعداد فاکتور خرید</span><strong>'+money(purchases.length)+'</strong></div><div class="stat"><span class="label">جمع خرید</span><strong>'+money(sum(purchases))+' تومان</strong></div><div class="stat"><span class="label">برگشت از خرید</span><strong>'+money(sum(returns))+' تومان</strong></div><div class="stat"><span class="label">خرید خالص</span><strong>'+money(sum(purchases)-sum(returns))+' تومان</strong></div></div><div class="panel" style="margin-top:16px;overflow:auto"><table class="table"><thead><tr><th>نوع سند</th><th>شماره</th><th>تأمین‌کننده</th><th>تاریخ</th><th>مبلغ (تومان)</th><th>وضعیت</th><th>همگام‌سازی</th></tr></thead><tbody>'+ (rows.length?rows.map(function(row){return '<tr><td>'+(row.invoice_kind==='purchase'?'خرید':'برگشت خرید')+'</td><td>'+esc(row.internal_number||row.external_number||'—')+'</td><td>'+esc(row.counterparty_name_snapshot||'—')+'</td><td>'+esc(row.issued_at?new Date(row.issued_at).toLocaleDateString('fa-IR'):'—')+'</td><td>'+money(row.total_toman)+'</td><td>'+esc(statusLabels[row.status]||row.status||'—')+'</td><td>'+ (row.pendingSync?'در صف ارسال':'ذخیره‌شده')+'</td></tr>';}).join(''):'<tr><td colspan="7">در این بازه فاکتور خریدی وجود ندارد.</td></tr>')+'</tbody></table></div>';
  } catch(error) {
    result.textContent='گزارش خرید دریافت نشد: '+error.message;
  }
}

async function loadDesktopLiveSalesReport() {
  const from = document.getElementById('desktopLiveReportFrom').value.trim();
  const to = document.getElementById('desktopLiveReportTo').value.trim();
  const result = document.getElementById('desktopLiveReportResult');
  try {
    const rows = await core().loadSalesGrossProfitReport(context(), from, to);
    const report = rows[0] || {};
    const sourceNote=report.report_source==='local_device'?'<p class="desktop-muted">این گزارش از داده‌های محلی همین دستگاه محاسبه شده است؛ فروش‌های دستگاه دیگر پس از همگام‌سازی اضافه می‌شوند.</p>':'';
    result.innerHTML = '<div class="desktop-report-grid">' +
      '<div class="stat"><span class="label">فروش تسویه‌شده</span><strong>' + money(report.sales_total_toman) + '</strong></div>' +
      '<div class="stat"><span class="label">برگشت فروش</span><strong>' + money(report.sales_returns_total_toman) + '</strong></div>' +
      '<div class="stat"><span class="label">سود ناخالص قطعی</span><strong>محافظت‌شده</strong></div>' +
      '<div class="stat"><span class="label">ردیف بدون بهای خرید</span><strong>' + money(report.missing_cost_sale_lines) + '</strong></div></div>'+sourceNote;
  } catch (error) { result.textContent = 'گزارش دریافت نشد: ' + error.message; }
}

function desktopOpenProductEditorFromModal() {
  if (desktopLiveSelection) openDesktopLiveProductEditor(desktopLiveSelection.id);
}
async function desktopAddProductToInvoice(kind) {
  if (!desktopLiveSelection) return;
  const product=desktopLiveSelection;
  const cart=desktopInvoiceCarts[kind];
  let costPrice=null,available=Number(product.stock||0);
  if(kind==='sale'){
    try{
      const state=await core().getProductInventory(context(),product.id);
      available=Number(state.quantity||0);
      if(available<1)return notice('موجودی قابل فروش این کالا صفر است.');
      if(state.averageCost===null||state.averageCost===undefined||!Number.isSafeInteger(Number(state.averageCost)))return notice('بهای تمام‌شده تاریخی این کالا مشخص نیست.');
      costPrice=Number(state.averageCost);
    }catch(error){return notice('دریافت موجودی کالا انجام نشد: '+error.message);}
  }
  const existing=cart.find(item=>item.productId===product.id);
  if(existing){
    if(kind==='sale'&&Number(existing.qty)+1>available)return notice('موجودی کافی نیست.');
    existing.qty+=1;
    if(kind==='sale')existing.costPrice=costPrice;
  } else {
    cart.push({productId:product.id,name:product.name,price:kind==='sale'?Number(product.sale_price_toman||0):0,costPrice,qty:1,lineDiscount:0,sku:product.sku||null,unitName:product.unit_name||'عدد'});
  }
  closeProduct();
  desktopSetPage(kind==='sale'?'فاکتور فروش':'فاکتور خرید');
}


async function syncPendingDesktopInvoices() {
  if(!core()||!context()||!navigator.onLine||!['owner','admin','manager'].includes(context().role))return;
  try {
    const drafts=await core().listLocalInvoices(context());
    for(const invoice of drafts){
      if(invoice.status!=='draft'||invoice.deleted)continue;
      try{await core().postInvoiceDraft(context(),invoice.id);}
      catch(error){console.warn('Desktop invoice remains queued for manager retry:',invoice.id,error);}
    }
  } catch(error) { console.warn('Desktop pending invoice scan deferred:',error); }
}

document.addEventListener('visibilitychange',function(){
  if(document.hidden&&desktopPurchasePricesUnlocked){
    desktopPurchasePricesUnlocked=false;
    if(desktopLivePage==='فاکتور خرید')renderDesktopInvoicePage('purchase');
  }
});

function updateDesktopConnectionStatus() {
  const node=document.getElementById('desktopConnectionStatus');
  if(!node)return;
  const online=navigator.onLine;
  node.textContent=online?'اتصال آنلاین':'حالت آفلاین · ذخیره روی دستگاه';
  node.classList.toggle('offline',!online);
}
function initializeDesktopLiveApp() {
  updateDesktopConnectionStatus();
  window.addEventListener('online',updateDesktopConnectionStatus);
  window.addEventListener('offline',updateDesktopConnectionStatus);
  window.printQueuedDesktopJob = printQueuedDesktopJob;
  window.addEventListener('online', function() {
    void refreshDesktopPrintQueueBadge();
    if (desktopLivePage === 'صف چاپ') void renderDesktopPrintQueue();
  });
  void refreshDesktopPrintQueueBadge();
  setInterval(function() {
    if (navigator.onLine) {
      void refreshDesktopPrintQueueBadge();
      if (desktopLivePage === 'صف چاپ') void renderDesktopPrintQueue();
    }
  }, 7000);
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
      if (userContext && userContext.offline && typeof window.setDesktopAuthMessage === 'function') window.setDesktopAuthMessage('در حالت آفلاین هستید؛ تغییرات در صف محلی ذخیره می‌شوند و پس از اتصال همگام خواهند شد.');
      if (userContext && navigator.onLine && core()) {
        core().syncNow(userContext).then(async function(){await syncPendingDesktopInvoices();renderDesktopLivePage(desktopLivePage);}).catch(function(error){console.warn('Initial desktop sync deferred; local queue preserved',error);renderDesktopLivePage(desktopLivePage);});
      } else renderDesktopLivePage(desktopLivePage);
    };
  }
  const originalClose = window.closeProduct;
  window.closeProduct = function() {
    if (typeof originalClose === 'function') originalClose();
    else document.getElementById('overlay').classList.remove('show');
  };
  async function startDesktopInitialSync(userContext) {
    if (!userContext || !navigator.onLine || !core()) {
      renderDesktopLivePage(desktopLivePage);
      return;
    }
    try {
      const result = await core().syncNow(userContext);
      await syncPendingDesktopInvoices();
      console.info('Desktop initial sync completed:', result?.pull || null);
    } catch (error) {
      console.warn('Desktop initial sync deferred; local queue preserved:', error);
    }
    await renderDesktopLivePage(desktopLivePage);
  }
  document.addEventListener('hesabman:desktop-authenticated', function(event) {
    void startDesktopInitialSync(event.detail || context());
  });
  document.addEventListener('hesabman:core-ready', function() {
    if (context()) void startDesktopInitialSync(context());
  });
  document.addEventListener('online', function() {
    if (core() && context()) core().syncNow(context()).then(async function() {
      await syncPendingDesktopInvoices();
      if (desktopLivePage === 'موجودی انبار' || desktopLivePage === 'نمای کلی') renderDesktopLiveProducts();
    }).catch(function(error) { console.warn('Desktop sync will retry', error); });
  });
  if (context()) void startDesktopInitialSync(context());
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializeDesktopLiveApp, { once: true });
} else {
  initializeDesktopLiveApp();
}
