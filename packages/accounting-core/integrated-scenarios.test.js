import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateInvoice,
  calculatePaymentStatus,
  calculateReturn,
  calculateInventoryState,
  calculateSalesProfit,
  calculateCashFlow,
  calculateExpensePosition,
  calculateStaffPosition,
  calculateSupplierBalance,
  calculateOutstandingBalances
} from './index.js';

test('integrated retail cycle keeps invoice, stock, payment, profit and cashflow ledgers consistent', () => {
  const purchase = calculateInvoice({
    type: 'purchase',
    items: [{ productId: 'P1', productName: 'کالای اصلی', quantity: 10, unitPrice: 100_000 }],
    invoiceDiscount: 100_000
  });
  assert.equal(purchase.total, 900_000);

  const purchasePayments = [
    { id: 'PP1', method: 'cash', amount: 400_000, status: 'cleared' },
    { id: 'PP2', method: 'cheque', amount: 500_000, status: 'pending' }
  ];
  const purchaseSettlement = calculatePaymentStatus({
    type: 'purchase', invoiceTotal: purchase.total, payments: purchasePayments
  });
  assert.equal(purchaseSettlement.clearedAmount, 400_000);
  assert.equal(purchaseSettlement.pendingChequeAmount, 500_000);
  assert.equal(purchaseSettlement.isSettled, false);
  assert.equal(purchaseSettlement.remainingToSettle, 500_000);

  const sale = calculateInvoice({
    type: 'sale',
    items: [{
      productId: 'P1', productName: 'کالای اصلی', quantity: 4,
      unitPrice: 180_000, costPrice: 90_000
    }],
    invoiceDiscount: 20_000
  });
  assert.equal(sale.total, 700_000);
  const saleCost = sale.lines.reduce((sum, line) => sum + line.costAmountSnapshot, 0);
  assert.equal(saleCost, 360_000);

  const saleSettlement = calculatePaymentStatus({
    type: 'sale',
    invoiceTotal: sale.total,
    payments: [
      { id: 'SP1', method: 'cash', amount: 300_000, status: 'cleared' },
      { id: 'SP2', method: 'card', amount: 400_000, status: 'cleared' }
    ]
  });
  assert.equal(saleSettlement.isSettled, true);

  const saleForReturn = {
    id: 'SALE-1', type: 'sale', total: sale.total, items: sale.lines
  };
  const saleReturn = calculateReturn({
    originalInvoice: saleForReturn,
    returnItems: [{ lineIndex: 0, quantity: 1 }]
  });
  assert.equal(saleReturn.total, 175_000);
  assert.equal(saleReturn.totalCost, 90_000);

  const inventory = calculateInventoryState({
    movements: [
      { type: 'purchase', quantity: 10, costAmount: purchase.total },
      { type: 'sale', quantity: 4 },
      { type: 'sale_return', quantity: 1, costAmount: saleReturn.totalCost }
    ]
  });
  assert.equal(inventory.quantity, 7);
  assert.equal(inventory.inventoryValue, 630_000);
  assert.equal(inventory.averageCost, 90_000);

  const profit = calculateSalesProfit({
    sales: [{
      id: 'SALE-1', total: sale.total, costTotal: saleCost, settled: true
    }],
    saleReturns: [{
      id: 'RETURN-1', originalInvoiceId: 'SALE-1',
      total: saleReturn.total, costTotal: saleReturn.totalCost
    }]
  });
  assert.equal(profit.netSales, 525_000);
  assert.equal(profit.netCostOfGoodsSold, 270_000);
  assert.equal(profit.grossProfit, 255_000);

  const cashflow = calculateCashFlow({
    events: [
      { id: 'S1', date: '1405/01/10', type: 'sale_receipt', amount: 700_000, status: 'cleared' },
      { id: 'P1', date: '1405/01/10', type: 'supplier_payment', amount: 400_000, status: 'cleared', method: 'cash' },
      { id: 'P2', date: '1405/01/10', type: 'supplier_payment', amount: 500_000, status: 'pending', method: 'cheque' },
      { id: 'R1', date: '1405/01/10', type: 'sale_refund', amount: 175_000, status: 'cleared' }
    ]
  });
  assert.equal(cashflow.inflows, 700_000);
  assert.equal(cashflow.outflows, 575_000);
  assert.equal(cashflow.netCashFlow, 125_000);
  assert.equal(cashflow.pendingCheques, 500_000);
});

test('supplier, expense and payroll balances never confuse obligations with cleared payments', () => {
  const supplier = calculateSupplierBalance({
    supplierId: 'SUP-1',
    purchaseInvoices: [{ id: 'PUR-1', supplierId: 'SUP-1', total: 900_000 }],
    payments: [
      { id: 'SUP-PAY-1', supplierId: 'SUP-1', amount: 400_000, status: 'cleared', method: 'cash' },
      { id: 'SUP-PAY-2', supplierId: 'SUP-1', amount: 500_000, status: 'pending', method: 'cheque' }
    ]
  });
  assert.equal(supplier.payableBalance, 500_000);
  assert.equal(supplier.pendingChequePayments, 500_000);

  const expense = calculateExpensePosition({
    expense: { id: 'EXP-1', category: 'اجاره', amount: 200_000 },
    payments: [
      { expenseId: 'EXP-1', amount: 50_000, status: 'cleared', method: 'transfer' },
      { expenseId: 'EXP-1', amount: 30_000, status: 'pending', method: 'cheque' }
    ]
  });
  assert.equal(expense.outstanding, 150_000);
  assert.equal(expense.clearedPayments, 50_000);
  assert.equal(expense.pendingChequePayments, 30_000);

  const staff = calculateStaffPosition({
    staffId: 'EMP-1',
    transactions: [
      { staffId: 'EMP-1', type: 'salary', amount: 300_000 },
      { staffId: 'EMP-1', type: 'commission', amount: 20_000 },
      { staffId: 'EMP-1', type: 'deduction', amount: 10_000 }
    ],
    payments: [
      { staffId: 'EMP-1', amount: 100_000, status: 'cleared', method: 'transfer' },
      { staffId: 'EMP-1', amount: 50_000, status: 'pending', method: 'cheque' }
    ],
    personalExpenses: [
      { staffId: 'EMP-1', amount: 80_000, description: 'هزینه شخصی' }
    ]
  });
  assert.equal(staff.netPayable, 310_000);
  assert.equal(staff.clearedPayments, 100_000);
  assert.equal(staff.payableBalance, 210_000);
  assert.equal(staff.personalExpenseTotal, 80_000);
  assert.equal(staff.personalExpensesAffectPayroll, false);

  const totals = calculateOutstandingBalances({
    supplierBalances: [supplier],
    expensePositions: [expense],
    staffPositions: [staff]
  });
  assert.equal(totals.supplierPayables, 500_000);
  assert.equal(totals.unpaidExpenses, 150_000);
  assert.equal(totals.payrollPayable, 210_000);
  assert.equal(totals.totalBusinessPayables, 860_000);
  assert.equal(totals.customerAccountsIncluded, false);
});

test('unsettled retail sales and their returns stay out of recognized sales and profit', () => {
  const result = calculateSalesProfit({
    sales: [
      { id: 'SETTLED', total: 1_000, costTotal: 600, settled: true },
      { id: 'OPEN', total: 2_000, costTotal: 1_000, settled: false }
    ],
    saleReturns: [
      { id: 'RETURN-OPEN', originalInvoiceId: 'OPEN', total: 500, costTotal: 250 }
    ]
  });
  assert.equal(result.settledSales, 1_000);
  assert.equal(result.salesReturns, 0);
  assert.equal(result.grossProfit, 400);
  assert.equal(result.settledSalesCount, 1);
});
