/**
 * Shared thermal receipt layout used by desktop printing and phone-to-laptop jobs.
 * No external fonts or network resources are required.
 */
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function formatToman(value) {
  return Number(value || 0).toLocaleString('fa-IR');
}

export function renderInvoiceReceipt({
  kind,
  calculation,
  meta = {},
  widthMm = 58
} = {}) {
  if (![58, 80, 210].includes(Number(widthMm))) {
    throw new RangeError('receipt_width_must_be_58_80_or_210_mm');
  }
  if (!calculation || !Array.isArray(calculation.lines)) {
    throw new TypeError('receipt_calculation_required');
  }
  const purchase = kind === 'purchase' || kind === 'purchase_return';
  const isReturn = kind === 'sale_return' || kind === 'purchase_return';
  const title = kind === 'sale' ? 'فاکتور فروش'
    : kind === 'purchase' ? 'فاکتور خرید'
    : kind === 'sale_return' ? 'برگشت از فروش'
    : kind === 'purchase_return' ? 'برگشت از خرید' : 'سند فروشگاه';
  const lines = calculation.lines.map((line, index) => {
    const name = escapeHtml(line.productNameSnapshot || line.name || 'کالا');
    const quantity = formatToman(line.quantity);
    const unitPrice = formatToman(line.unitPriceSnapshot ?? line.unitPrice ?? 0);
    const discount = Number(line.lineDiscount || 0);
    const amount = formatToman(line.finalAmount ?? line.amount ?? 0);
    return [
      '<div class="item">',
      '<div class="item-name">', String(index + 1).toLocaleString('fa-IR'), '. ', name, '</div>',
      '<div class="item-meta"><span>', quantity, ' × ', unitPrice, '</span><b>', amount, '</b></div>',
      discount > 0 ? '<div class="item-discount">تخفیف ردیف: ' + formatToman(discount) + '</div>' : '',
      '</div>'
    ].join('');
  }).join('');
  const paymentStatus = meta.paymentStatus || {};
  const paymentRows = Array.isArray(meta.paymentRows) ? meta.paymentRows : [];
  const paymentDetails = paymentRows.map(row =>
    '<div class="pair"><span>' + escapeHtml(row.methodLabel || row.method || 'پرداخت') +
    '</span><b>' + formatToman(row.amount) + '</b></div>'
  ).join('');
  const party = meta.supplier?.name || meta.counterpartyName || meta.customer || '—';
  const date = meta.date || meta.issuedAt || '';
  const invoiceNumber = meta.invoiceNumber || meta.internalNumber || '—';
  const subtotal = calculation.subtotal ?? calculation.total ?? 0;
  const lineDiscount = calculation.lineDiscountTotal ?? 0;
  const invoiceDiscount = calculation.invoiceDiscount ?? 0;
  const total = calculation.total ?? 0;
  const cleared = paymentStatus.clearedAmount ?? 0;
  const pendingCheque = paymentStatus.pendingChequeAmount ?? 0;
  const remaining = paymentStatus.remainingToSettle ?? Math.max(0, Number(total) - Number(cleared));
  const contentWidth = Number(widthMm) - 6;
  return [
    '<style>',
    '@page{size:', Number(widthMm), Number(widthMm) === 210 ? 'mm 297mm' : 'mm auto', ';margin:3mm}',
    '#desktopPrintArea{display:none!important;width:', contentWidth, 'mm!important;max-width:', contentWidth, 'mm!important;margin:0 auto!important;padding:0!important;color:#111!important;background:#fff!important;font-family:Tahoma,Arial,sans-serif!important;direction:rtl!important;font-size:9pt!important;line-height:1.55!important}',
    '#desktopPrintArea *{box-sizing:border-box!important;visibility:visible!important}',
    '@media print{body>*:not(#desktopPrintArea){display:none!important}#desktopPrintArea{display:block!important;position:absolute!important;left:0!important;top:0!important}}',
    '#desktopPrintArea .receipt{text-align:right;width:100%}',
    '#desktopPrintArea .center{text-align:center}',
    '#desktopPrintArea .rule{border-top:1px dashed #444;margin:7px 0}',
    '#desktopPrintArea h1{font-size:13pt;margin:0 0 3px;font-weight:700}',
    '#desktopPrintArea h2{font-size:11pt;margin:2px 0 7px}',
    '#desktopPrintArea p{margin:2px 0}',
    '#desktopPrintArea .pair,#desktopPrintArea .item-meta{display:flex;justify-content:space-between;gap:6px;align-items:flex-start}',
    '#desktopPrintArea .item{padding:5px 0;border-bottom:1px dashed #bbb;break-inside:avoid}',
    '#desktopPrintArea .item-name{font-weight:700;overflow-wrap:anywhere}',
    '#desktopPrintArea .item-meta{font-size:8.5pt;margin-top:2px}',
    '#desktopPrintArea .item-discount{font-size:8pt;color:#333}',
    '#desktopPrintArea .total{font-size:11pt;font-weight:700}',
    '#desktopPrintArea .footer{font-size:8pt;text-align:center;margin-top:10px}',
    '</style>',
    '<section class="receipt">',
    '<header class="center"><h1>گالری پرشین</h1><h2>حساب من ۲۱ · ', title, '</h2></header>',
    '<div class="rule"></div>',
    '<div class="pair"><span>شماره فاکتور</span><b>', escapeHtml(invoiceNumber), '</b></div>',
    '<div class="pair"><span>تاریخ</span><b>', escapeHtml(date), '</b></div>',
    '<div class="pair"><span>', purchase ? 'تأمین‌کننده' : 'مشتری', '</span><b>', escapeHtml(party), '</b></div>',
    '<div class="rule"></div>',
    lines,
    '<div class="rule"></div>',
    '<div class="pair"><span>جمع کالاها</span><b>', formatToman(subtotal), ' تومان</b></div>',
    lineDiscount > 0 ? '<div class="pair"><span>تخفیف ردیف‌ها</span><b>' + formatToman(lineDiscount) + '</b></div>' : '',
    invoiceDiscount > 0 ? '<div class="pair"><span>تخفیف کل فاکتور</span><b>' + formatToman(invoiceDiscount) + '</b></div>' : '',
    '<div class="pair total"><span>مبلغ نهایی</span><b>', formatToman(total), ' تومان</b></div>',
    '<div class="rule"></div>',
    paymentDetails,
    '<div class="pair"><span>', isReturn ? 'مبلغ برگشت' : 'پرداخت قطعی', '</span><b>', formatToman(cleared), '</b></div>',
    '<div class="pair"><span>چک در انتظار وصول</span><b>', formatToman(pendingCheque), '</b></div>',
    '<div class="pair total"><span>', isReturn ? 'مانده برگشت' : 'مانده تا تسویه', '</span><b>', formatToman(remaining), '</b></div>',
    meta.notes ? '<div class="rule"></div><p>توضیحات: ' + escapeHtml(meta.notes) + '</p>' : '',
    '<div class="rule"></div>',
    '<div class="footer">ممنون از خرید شما<br>مهر و امضا</div>',
    '</section>'
  ].join('');
}
