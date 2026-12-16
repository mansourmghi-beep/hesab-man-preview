import test from 'node:test';
import assert from 'node:assert/strict';

import { calculateInvoice } from './invoices.js';
import { calculatePaymentStatus } from './payments.js';
import { calculateInventoryState } from './inventory.js';
import { calculateReturn } from './returns.js';
import { calculateSupplierBalance } from './suppliers.js';
import { calculateExpensePosition } from './expenses.js';
import { calculateStaffPosition } from './staff.js';
import {
  calculateCashFlow,
  calculateSalesProfit,
  calculateOutstandingBalances
} from './reports.js';

test('end-to-end retail cycle: purchase, sale, partial payment, settlement and sale return', () => {
  const purchase = calculateInvoice({
    type: 'purchase',
    items: [{ productId: 'P1', productName: 'کالای آزمایشی', quantity: 10, unitPrice: 1_000 }]
  });
  assert.equal(purchase.total, 10_000);
  assert.equal(purchase.lines[0].costAmountSnapshot, 10_000);

  let inventory = calculateInventoryState({
    movements: [{
      type: 'purchase',
      quantity: purchase.lines[0].quantity,
      costAmount: purchase.lines[0].costAmountSnapshot
    }]
  });
  assert.equal(inventory.quantity, 10);
  assert.equal(inventory.averageCost, 1_000);

  const sale = calculateInvoice({
    type: 'sale',
    items: [{
      productId: 'P1', productName: 'کالای آزمایشی',
      quantity: 4, unitPrice: 2_000, costPrice: inventory.averageCost
    }],
    invoiceDiscount: 1_000
  });
  assert.equal(sale.total, 7_000);
  assert.equal(sale.lines[0].costAmountSnapshot, 4_000);

  const partial = calculatePaymentStatus({
    type: 'sale',
    invoiceTotal: sale.total,
    payments: [{ id: 'SP1', method: 'cash', amount: 3_000, status: 'cleared' }]
  });
  assert.equal(partial.isSettled, false);
  assert.equal(partial.remainingToSettle, 4_000);

  const settled = calculatePaymentStatus({
    type: 'sale',
    invoiceTotal: sale.total,
    payments: [
      { id: 'SP1', method: 'cash', amount: 3_000, status: 'cleared' },
      { id: 'SP2', method: 'card', amount: 4_000, status: 'cleared' }
    ]
  });
  assert.equal(settled.isSettled, true);

  inventory = calculateInventoryState({
    movements: [
      { type: 'purchase', quantity: 10, costAmount: 10_000 },
      { type: 'sale', quantity: 4 }
    ]
  });
  assert.equal(inventory.quantity, 6);
  assert.equal(inventory.inventoryValue, 6_000);

  const saleReturn = calculateReturn({
    originalInvoice: { id: 'S1', type: 'sale', items: sale.lines },
    returnItems: [{ lineIndex: 0, quantity: 1 }]
  });
  assert.equal(saleReturn.total, 1_750);
  assert.equal(saleReturn.totalCost, 1_000);

  inventory = calculateInventoryState({
    movements: [
      { type: 'purchase', quantity: 10, costAmount: 10_000 },
      { type: 'sale', quantity: 4 },
      {
        type: 'sale_return',
        quantity: saleReturn.lines[0].quantity,
        costAmount: saleReturn.lines[0].costAmount
      }
    ]
  });
  assert.equal(inventory.quantity, 7);
  assert.equal(inventory.inventoryValue, 7_000);

  const profit = calculateSalesProfit({
    sales: [{
      id: 'S1', total: sale.total,
      costTotal: sale.lines[0].costAmountSnapshot,
      settled: settled.isSettled
    }],
    saleReturns: [{
      originalInvoiceId: 'S1',
      total: saleReturn.total,
      costTotal: saleReturn.totalCost
    }]
  });
  assert.equal(profit.netSales, 5_250);
  assert.equal(profit.netCostOfGoodsSold, 3_000);
  assert.equal(profit.grossProfit, 2_250);
});

test('unsettled retail sale remains outside main sales and profit reports', () => {
  const sale = calculateInvoice({
    type: 'sale',
    items: [{
      productId: 'P1', productName: 'کالا',
      quantity: 2, unitPrice: 1_000, costPrice: 600
    }]
  });
  const payment = calculatePaymentStatus({
    type: 'sale',
    invoiceTotal: sale.total,
    payments: [{ method: 'cash', amount: 500, status: 'cleared' }]
  });
  const report = calculateSalesProfit({
    sales: [{
      id: 'S2', total: sale.total,
      costTotal: sale.lines[0].costAmountSnapshot,
      settled: payment.isSettled
    }]
  });
  assert.equal(payment.isSettled, false);
  assert.equal(report.settledSales, 0);
  assert.equal(report.grossProfit, 0);
});

test('purchase return, supplier ledger and inventory use the original acquisition snapshot', () => {
  const purchase = calculateInvoice({
    type: 'purchase',
    items: [{ productId: 'P1', productName: 'کالا', quantity: 10, unitPrice: 1_000 }]
  });
  const purchaseReturn = calculateReturn({
    originalInvoice: { id: 'P1-INV', type: 'purchase', items: purchase.lines },
    returnItems: [{ lineIndex: 0, quantity: 2 }]
  });
  assert.equal(purchaseReturn.total, 2_000);
  assert.equal(purchaseReturn.totalCost, 2_000);

  const supplier = calculateSupplierBalance({
    supplierId: 'SUP1',
    purchaseInvoices: [{ id: 'P1-INV', supplierId: 'SUP1', total: purchase.total }],
    purchaseReturns: [{
      id: 'PR1', supplierId: 'SUP1',
      originalInvoiceId: 'P1-INV', total: purchaseReturn.total
    }],
    payments: [
      { id: 'PAY1', supplierId: 'SUP1', amount: 3_000, status: 'cleared', method: 'cash' },
      { id: 'CHK1', supplierId: 'SUP1', amount: 2_000, status: 'pending', method: 'cheque' }
    ]
  });
  assert.equal(supplier.netPurchases, 8_000);
  assert.equal(supplier.payableBalance, 5_000);
  assert.equal(supplier.pendingChequePayments, 2_000);

  const inventory = calculateInventoryState({
    movements: [
      { type: 'purchase', quantity: 10, costAmount: purchase.lines[0].costAmountSnapshot },
      { type: 'purchase_return', quantity: 2, costAmount: purchaseReturn.lines[0].costAmount }
    ]
  });
  assert.equal(inventory.quantity, 8);
  assert.equal(inventory.inventoryValue, 8_000);
});

test('store expenses, payroll and staff personal expenses stay separate', () => {
  const expense = calculateExpensePosition({
    expense: { id: 'E1', category: 'rent', amount: 1_000 },
    payments: [
      { expenseId: 'E1', amount: 400, status: 'cleared', method: 'transfer' },
      { expenseId: 'E1', amount: 200, status: 'pending', method: 'cheque' }
    ]
  });
  const staff = calculateStaffPosition({
    staffId: 'EMP1',
    transactions: [
      { staffId: 'EMP1', type: 'salary', amount: 2_000 },
      { staffId: 'EMP1', type: 'commission', amount: 500 }
    ],
    payments: [{ staffId: 'EMP1', amount: 500, status: 'cleared', method: 'cash' }],
    personalExpenses: [{ staffId: 'EMP1', amount: 150 }]
  });
  assert.equal(expense.outstanding, 600);
  assert.equal(expense.clearedPayments, 400);
  assert.equal(staff.payableBalance, 2_000);
  assert.equal(staff.personalExpenseTotal, 150);
  assert.equal(staff.personalExpensesAffectPayroll, false);

  const balances = calculateOutstandingBalances({
    supplierBalances: [{ payableBalance: 5_000, supplierCredit: 0 }],
    expensePositions: [expense],
    staffPositions: [staff]
  });
  assert.equal(balances.totalBusinessPayables, 7_600);
});

test('cash flow uses cleared events only and excludes expense obligations and pending cheques', () => {
  const cashflow = calculateCashFlow({
    events: [
      { id: '1', date: '1405/01/01', type: 'sale_receipt', amount: 7_000, status: 'cleared' },
      { id: '2', date: '1405/01/01', type: 'supplier_payment', amount: 3_000, status: 'cleared' },
      { id: '3', date: '1405/01/01', type: 'sale_refund', amount: 1_750, status: 'cleared' },
      { id: '4', date: '1405/01/01', type: 'expense_payment', amount: 400, status: 'cleared' },
      { id: '5', date: '1405/01/01', type: 'staff_payment', amount: 500, status: 'cleared' },
      { id: '6', date: '1405/01/01', type: 'supplier_payment', amount: 2_000, status: 'pending', method: 'cheque' }
    ]
  });
  assert.equal(cashflow.inflows, 7_000);
  assert.equal(cashflow.outflows, 5_650);
  assert.equal(cashflow.netCashFlow, 1_350);
  assert.equal(cashflow.pendingCheques, 2_000);
});

test('all calculations leave source records unchanged', () => {
  const original = {
    sales: [{ id: 'S1', total: 100, costTotal: 60, settled: true }],
    events: [{ id: 'E1', date: '1405/01/01', type: 'sale_receipt', amount: 100 }]
  };
  const snapshot = structuredClone(original);
  calculateSalesProfit({ sales: original.sales });
  calculateCashFlow({ events: original.events });
  assert.deepEqual(original, snapshot);
});
