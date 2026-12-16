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
      '<div class="stat"><span class="label">ارزش موجودی</span><strong id="desktopLiveInventoryValue">محافظت‌شده</strong><small>اطلاعات بهای خرید محرمانه است</small></div>',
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
  if (name === 'طرف‌حساب‌ها') { await renderDesktopSuppliers(); return; }
  if (name === 'هزینه‌های فروشگاه') { await renderDesktopExpenses(); return; }
  if (name === 'فروشنده‌ها') { await renderDesktopStaff(); return; }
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
    const value = null;
    const warnings = desktopLiveProducts.filter(function(product) { return Number(product.stock) < 0 || (product.inventoryValue == null && Number(product.stock) !== 0); }).length;
    document.getElementById('desktopLiveProductCount').textContent = desktopLiveProducts.length.toLocaleString('fa-IR');
    document.getElementById('desktopLiveStockCount').textContent = quantity.toLocaleString('fa-IR');
    document.getElementById('desktopLiveInventoryValue').textContent = 'محافظت‌شده';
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
      : '<input id="desktopLiveForm_'+esc(field[1])+'" value="'+esc(field[2])+'">';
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
    host.innerHTML='<div class="desktop-toolbar"><input id="desktopStaffSearch" placeholder="جستجوی نام، سمت یا تلفن..."><button class="btn primary" id="desktopAddStaff">＋ افزودن کارمند</button></div><div class="panel"><table class="table"><thead><tr><th>نام</th><th>سمت</th><th>حقوق و مزایا</th><th>پرداخت قطعی</th><th>مانده طلب</th><th>چک در انتظار</th><th>هزینه شخصی</th><th>عملیات</th></tr></thead><tbody id="desktopStaffRows"></tbody></table><p class="desktop-muted">تعهد حقوق، پرداخت واقعی و هزینه شخصی کارکنان سه ثبت مستقل هستند. پرداخت چک تا زمان وصول، پرداخت قطعی نیست. گردش‌ها append-only هستند و حذف مستقیم ندارند.</p></div>';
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
      '<div class="stat"><span class="label">سود ناخالص قطعی</span><strong>محافظت‌شده</strong></div>' +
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
  document.addEventListener('hesabman:core-ready', function() {
    if (context()) renderDesktopLivePage(desktopLivePage);
  });
  document.addEventListener('online', function() {
    if (core() && context()) core().syncNow(context()).then(async function() {
      await syncPendingDesktopInvoices();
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
