/**
 * Offline-first operations records shared by mobile and desktop.
 * Supplier/staff master data and expense obligations use the normal revisioned
 * outbox. Actual expense/staff payments use a separate append-only command.
 */
import { parseToman } from '../../packages/accounting-core/money.js';
import { createSyncUuid } from './sync-queue.js';
import { getLocalEntity, listLocalEntities, saveLocalEntity } from './offline-repository.js';

function text(value, field, { optional = false, max = 2000 } = {}) {
  const result = String(value ?? '').trim();
  if (!result && !optional) throw new TypeError(field + '_required');
  if (result.length > max) throw new RangeError(field + '_too_long');
  return result || null;
}
function amount(value, field, { positive = false } = {}) {
  const result = parseToman(value);
  if (positive ? result <= 0 : result < 0) throw new RangeError(field + (positive ? '_must_be_positive' : '_must_not_be_negative'));
  return result;
}
function store(context) {
  return text(context?.storeId, 'context_store_id');
}
function id(value, field) {
  return text(value, field);
}
function strictIsoDate(value, field) {
  const dateText = text(value, field, { max: 10 });
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText);
  if (!match) throw new TypeError(field + '_invalid');
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1 || date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new TypeError(field + '_invalid');
  }
  return dateText;
}
function payload(storeId, entityId, fields) {
  return Object.freeze({ id: entityId, store_id: storeId, ...fields });
}
async function upsertMaster(context, table, entityId, fields, { db, commandId } = {}) {
  const storeId = store(context);
  const current = entityId ? await getLocalEntity({ storeId, entityTable: table, entityId, includeDeleted: true }, { db }) : null;
  if (entityId && !current) throw new Error(table + '_not_found');
  if (current?.deleted) throw new Error(table + '_archived');
  const nextId = entityId || createSyncUuid();
  const nextPayload = payload(storeId, nextId, fields);
  return saveLocalEntity({
    context, entityTable: table, entityId: nextId,
    operation: current ? 'update' : 'insert',
    baseRevision: current?.entityRevision ?? 0,
    commandId, payload: nextPayload,
    localMetadata: current?.localMetadata
  }, { db });
}
async function archiveMaster(context, table, entityId, { db, commandId } = {}) {
  const storeId = store(context);
  const current = await getLocalEntity({ storeId, entityTable: table, entityId, includeDeleted: true }, { db });
  if (!current) throw new Error(table + '_not_found');
  if (current.deleted) return Object.freeze({ entity: current, duplicate: true });
  return saveLocalEntity({
    context, entityTable: table, entityId,
    operation: 'delete',
    baseRevision: current.entityRevision,
    commandId,
    payload: current.payload,
    localMetadata: current.localMetadata
  }, { db });
}

export function normalizeSupplier(input = {}) {
  return Object.freeze({
    name: text(input.name, 'supplier_name', { max: 250 }),
    phone: text(input.phone, 'supplier_phone', { optional: true, max: 80 }),
    address: text(input.address, 'supplier_address', { optional: true, max: 1000 }),
    notes: text(input.notes, 'supplier_notes', { optional: true, max: 2000 })
  });
}
export async function saveSupplier(context, input, options = {}) {
  return upsertMaster(context, 'suppliers', options.id || input?.id || null, normalizeSupplier(input), options);
}
export async function archiveSupplier(context, supplierId, options = {}) {
  return archiveMaster(context, 'suppliers', id(supplierId, 'supplier_id'), options);
}
export async function listSuppliers(context, { db, includeDeleted = false } = {}) {
  const records = await listLocalEntities({ storeId: store(context), entityTable: 'suppliers', includeDeleted }, { db });
  return Object.freeze(records.map(record => Object.freeze({
    ...record.payload, entityRevision: record.entityRevision,
    syncState: record.syncState, pendingSync: record.pendingSync
  })));
}

export function normalizeStoreExpense(input = {}) {
  const incurredAt = text(input.incurred_at ?? input.incurredAt, 'expense_incurred_at', { max: 80 });
  if (!Number.isFinite(Date.parse(incurredAt))) throw new TypeError('expense_incurred_at_invalid');
  return Object.freeze({
    title: text(input.title, 'expense_title', { max: 250 }),
    category: text(input.category, 'expense_category', { optional: true, max: 120 }),
    amount_toman: amount(input.amount_toman ?? input.amountToman ?? input.amount, 'expense_amount', { positive: true }),
    incurred_at: new Date(incurredAt).toISOString(),
    notes: text(input.notes, 'expense_notes', { optional: true, max: 2000 })
  });
}
export async function saveStoreExpense(context, input, options = {}) {
  return upsertMaster(context, 'store_expenses', options.id || input?.id || null, normalizeStoreExpense(input), options);
}
export async function archiveStoreExpense(context, expenseId, options = {}) {
  const current = await getLocalEntity({
    storeId: store(context), entityTable: 'store_expenses',
    entityId: id(expenseId, 'expense_id'), includeDeleted: true
  }, { db: options.db });
  if (!current) throw new Error('store_expense_not_found');
  if (current.deleted) return Object.freeze({ entity: current, duplicate: true });
  if (current.payload.payment_id) throw new Error('paid_expense_requires_reversal_workflow');
  return archiveMaster(context, 'store_expenses', expenseId, options);
}
export async function listStoreExpenses(context, { db, includeDeleted = false } = {}) {
  const records = await listLocalEntities({ storeId: store(context), entityTable: 'store_expenses', includeDeleted }, { db });
  return Object.freeze(records.map(record => Object.freeze({
    ...record.payload, entityRevision: record.entityRevision,
    syncState: record.syncState, pendingSync: record.pendingSync
  })));
}

export function normalizeStaff(input = {}) {
  const active = input.is_active ?? input.isActive ?? true;
  if (typeof active !== 'boolean') throw new TypeError('staff_is_active_must_be_boolean');
  return Object.freeze({
    name: text(input.name, 'staff_name', { max: 250 }),
    phone: text(input.phone, 'staff_phone', { optional: true, max: 80 }),
    role_title: text(input.role_title ?? input.roleTitle, 'staff_role_title', { optional: true, max: 150 }),
    is_active: active
  });
}
export async function saveStaff(context, input, options = {}) {
  return upsertMaster(context, 'staff', options.id || input?.id || null, normalizeStaff(input), options);
}
export async function archiveStaff(context, staffId, options = {}) {
  return archiveMaster(context, 'staff', id(staffId, 'staff_id'), options);
}
export async function listStaff(context, { db, includeDeleted = false, includeInactive = true } = {}) {
  const records = await listLocalEntities({ storeId: store(context), entityTable: 'staff', includeDeleted }, { db });
  return Object.freeze(records
    .filter(record => includeInactive || record.payload.is_active)
    .map(record => Object.freeze({
      ...record.payload, entityRevision: record.entityRevision,
      syncState: record.syncState, pendingSync: record.pendingSync
    })));
}

/**
 * Creates an append-only payment command. Cheques start pending; other methods
 * are cleared. Expense settlement is a single full-amount event per current
 * database contract; staff payments may be installments or advances.
 */
export function prepareIndependentPayment(context, input = {}, { commandId = createSyncUuid(), checkIdempotencyKey = createSyncUuid() } = {}) {
  const storeId = store(context);
  const targetType = input.target_type ?? input.targetType;
  if (!['store_expense', 'staff'].includes(targetType)) throw new TypeError('unsupported_independent_payment_target');
  const targetId = id(input.target_id ?? input.targetId, 'payment_target_id');
  const method = input.method;
  if (!['cash', 'card', 'transfer', 'cheque', 'other'].includes(method)) throw new TypeError('invalid_payment_method');
  const paidAt = text(input.paid_at ?? input.paidAt ?? new Date().toISOString(), 'payment_paid_at', { max: 80 });
  if (!Number.isFinite(Date.parse(paidAt))) throw new TypeError('payment_paid_at_invalid');
  const payment = {
    id: commandId,
    store_id: storeId,
    target_type: targetType,
    target_id: targetId,
    amount_toman: amount(input.amount_toman ?? input.amountToman ?? input.amount, 'payment_amount', { positive: true }),
    paid_at: new Date(paidAt).toISOString(),
    method,
    is_cleared: method !== 'cheque',
    reference_number: text(input.reference_number ?? input.referenceNumber, 'payment_reference', { optional: true, max: 150 }),
    notes: text(input.notes, 'payment_notes', { optional: true, max: 1000 })
  };
  if (method === 'cheque') {
    payment.check_idempotency_key = checkIdempotencyKey;
    payment.check_due_date = strictIsoDate(
      input.check_due_date ?? input.checkDueDate,
      'check_due_date'
    );
    payment.check_serial_number = text(input.check_serial_number ?? input.checkSerialNumber, 'check_serial', { optional: true, max: 100 });
    payment.check_bank_name = text(input.check_bank_name ?? input.checkBankName, 'check_bank', { optional: true, max: 150 });
    payment.check_branch_name = text(input.check_branch_name ?? input.checkBranchName, 'check_branch', { optional: true, max: 150 });
    payment.check_notes = text(input.check_notes ?? input.checkNotes, 'check_notes', { optional: true, max: 1000 });
  }
  return Object.freeze({
    context,
    entityTable: 'independent_payment_commands',
    entityId: commandId,
    operation: 'insert',
    baseRevision: 0,
    commandId,
    payload: Object.freeze(payment)
  });
}
export async function recordIndependentPayment(context, input, options = {}) {
  const command = prepareIndependentPayment(context, input, options);
  if (command.payload.target_type === 'store_expense') {
    const expense = await getLocalEntity({
      storeId: store(context), entityTable: 'store_expenses',
      entityId: command.payload.target_id
    }, { db: options.db });
    if (!expense) throw new Error('store_expense_not_found');
    if (expense.payload.payment_id) throw new Error('store_expense_already_paid');
    if (expense.payload.amount_toman !== command.payload.amount_toman) {
      throw new RangeError('expense_payment_must_match_full_expense_amount');
    }
  } else {
    const staff = await getLocalEntity({
      storeId: store(context), entityTable: 'staff',
      entityId: command.payload.target_id
    }, { db: options.db });
    if (!staff || !staff.payload.is_active) throw new Error('active_staff_not_found');
  }
  return saveLocalEntity(command, { db: options.db });
}


/** Appends a salary/commission/bonus/benefit/deduction obligation offline. */
export function prepareStaffTransaction(context, input = {}, { commandId = createSyncUuid() } = {}) {
  if (!['owner', 'admin', 'manager'].includes(context?.role)) throw new Error('payroll_role_requires_manager');
  const storeId = store(context);
  const staffId = id(input.staff_id ?? input.staffId, 'staff_id');
  const entryType = input.entry_type ?? input.entryType;
  if (!['salary', 'commission', 'bonus', 'benefit', 'deduction'].includes(entryType)) {
    throw new TypeError('invalid_staff_transaction_type');
  }
  const occurredAt = text(input.occurred_at ?? input.occurredAt ?? new Date().toISOString(), 'staff_transaction_date', { max: 80 });
  if (!Number.isFinite(Date.parse(occurredAt))) throw new TypeError('staff_transaction_date_invalid');
  const payload = Object.freeze({
    id: commandId,
    store_id: storeId,
    staff_id: staffId,
    entry_type: entryType,
    amount_toman: amount(input.amount_toman ?? input.amountToman ?? input.amount, 'staff_transaction_amount', { positive: true }),
    occurred_at: new Date(occurredAt).toISOString(),
    note: text(input.note ?? input.notes, 'staff_transaction_note', { optional: true, max: 1000 })
  });
  return Object.freeze({
    context,
    entityTable: 'staff_transaction_commands',
    entityId: commandId,
    operation: 'insert',
    baseRevision: 0,
    commandId,
    payload
  });
}
export async function recordStaffTransaction(context, input, options = {}) {
  const command = prepareStaffTransaction(context, input, options);
  const staff = await getLocalEntity({
    storeId: store(context),
    entityTable: 'staff',
    entityId: command.payload.staff_id
  }, { db: options.db });
  if (!staff || !staff.payload.is_active) throw new Error('active_staff_not_found');
  return saveLocalEntity(command, { db: options.db });
}


/** Records staff personal notes/expenses as informational data only. */
export function prepareStaffPersonalExpense(context, input = {}, { commandId = createSyncUuid() } = {}) {
  if (!['owner', 'admin', 'manager'].includes(context?.role)) throw new Error('staff_personal_expense_role_requires_manager');
  const storeId = store(context);
  const staffId = id(input.staff_id ?? input.staffId, 'staff_id');
  const staffName = text(input.staff_name_snapshot ?? input.staffNameSnapshot, 'staff_name_snapshot', { max: 250 });
  const occurredAt = text(input.occurred_at ?? input.occurredAt ?? new Date().toISOString(), 'staff_personal_expense_date', { max: 80 });
  if (!Number.isFinite(Date.parse(occurredAt))) throw new TypeError('staff_personal_expense_date_invalid');
  return Object.freeze({
    context,
    entityTable: 'staff_personal_expense_commands',
    entityId: commandId,
    operation: 'insert',
    baseRevision: 0,
    commandId,
    payload: Object.freeze({
      id: commandId,
      store_id: storeId,
      staff_id: staffId,
      staff_name_snapshot: staffName,
      title: text(input.title, 'staff_personal_expense_title', { max: 250 }),
      amount_toman: amount(input.amount_toman ?? input.amountToman ?? input.amount, 'staff_personal_expense_amount', { positive: true }),
      occurred_at: new Date(occurredAt).toISOString(),
      notes: text(input.notes, 'staff_personal_expense_notes', { optional: true, max: 1000 })
    })
  });
}
export async function recordStaffPersonalExpense(context, input, options = {}) {
  const command = prepareStaffPersonalExpense(context, input, options);
  const staff = await getLocalEntity({
    storeId: store(context),
    entityTable: 'staff',
    entityId: command.payload.staff_id
  }, { db: options.db });
  if (!staff || !staff.payload.is_active) throw new Error('active_staff_not_found');
  return saveLocalEntity(command, { db: options.db });
}
