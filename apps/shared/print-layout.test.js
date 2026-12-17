import test from 'node:test';
import assert from 'node:assert/strict';
import { renderInvoiceReceipt } from './print-layout.js';

const calculation = {
  lines: [{
    productNameSnapshot: 'مانتو مشکی',
    quantity: 2,
    unitPriceSnapshot: 150000,
    lineDiscount: 10000,
    finalAmount: 290000
  }],
  subtotal: 300000,
  lineDiscountTotal: 10000,
  invoiceDiscount: 5000,
  total: 285000
};

test('renders a narrow 58mm receipt with invoice and settlement totals', () => {
  const html = renderInvoiceReceipt({
    kind: 'sale',
    calculation,
    widthMm: 58,
    meta: {
      invoiceNumber: 'ف-۱۲',
      date: '۱۴۰۵/۰۹/۲۶',
      counterpartyName: 'مشتری گذری',
      paymentStatus: {
        clearedAmount: 200000,
        pendingChequeAmount: 50000,
        remainingToSettle: 85000
      }
    }
  });
  assert.match(html, /@page\{size:58mm auto;margin:3mm\}/);
  assert.match(html, /فاکتور فروش/);
  assert.match(html, /مانتو مشکی/);
  assert.match(html, /۲۸۵٬۰۰۰/);
  assert.match(html, /۸۵٬۰۰۰/);
});

test('supports 80mm thermal paper and escapes user-controlled text', () => {
  const html = renderInvoiceReceipt({
    kind: 'purchase',
    calculation,
    widthMm: 80,
    meta: {
      supplier: { name: '<img src=x onerror=alert(1)>' },
      invoiceNumber: 'PO-1'
    }
  });
  assert.match(html, /@page\{size:80mm auto;margin:3mm\}/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
});

test('supports A4-width paper with a fixed A4 page size', () => {
  const html = renderInvoiceReceipt({ kind: 'sale', calculation, widthMm: 210 });
  assert.match(html, /@page\\{size:210mm 297mm;margin:3mm\\}/);
});

test('rejects unsupported paper widths and missing calculation lines', () => {
  assert.throws(() => renderInvoiceReceipt({ calculation, widthMm: 72 }), /receipt_width_must_be_58_80_or_210_mm/);
  assert.throws(() => renderInvoiceReceipt({ kind: 'sale', widthMm: 58 }), /receipt_calculation_required/);
});


test('renders sale and purchase return titles and refund labels', () => {
  const html = renderInvoiceReceipt({
    kind: 'purchase_return',
    calculation,
    widthMm: 58,
    meta: {
      supplier: { name: 'تأمین‌کننده آزمایشی' },
      paymentStatus: {
        clearedAmount: calculation.total,
        pendingChequeAmount: 0,
        remainingToSettle: 0
      }
    }
  });
  assert.match(html, /برگشت از خرید/);
  assert.match(html, /تأمین‌کننده/);
  assert.match(html, /مبلغ برگشت/);
  assert.match(html, /مانده برگشت/);
});
