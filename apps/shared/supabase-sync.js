/**
 * Supabase sync transport for the offline command queue.
 *
 * Uses only public RPC wrappers and authenticated user sessions. Remote pull
 * pages are acknowledged only after the caller has durably applied them.
 */
import { getLocalEntity } from './offline-repository.js';
import {
  listSyncCommands,
  listCheckTransitionCommands,
  markCheckTransitionSending,
  acknowledgeCheckTransitionCommand,
  failCheckTransitionCommand,
  listPaymentReversalCommands,
  markPaymentReversalSending,
  acknowledgePaymentReversalCommand,
  failPaymentReversalCommand,
  markSyncCommandSending,
  acknowledgeSyncCommand,
  recordSyncConflict,
  markSyncCommandFailed,
  getSyncCursor,
  saveSyncCursor
} from './sync-queue.js';
import { markLocalEntitySynced, markLocalEntityConflict, markLocalEntityFailed } from './offline-repository.js';
import { createStockBasis } from './stock-basis.js';

const SUPPORTED_ENTITIES = new Set([
  'product_categories',
  'products',
  'suppliers',
  'staff',
  'store_expenses',
  'invoices',
  'invoice_items',
  'payment_commands',
  'independent_payment_commands',
  'stock_commands',
  'staff_transaction_commands',
  'staff_personal_expense_commands'
]);
const MANAGER_ROLES = new Set(['owner', 'admin', 'manager']);
const COMMAND_ROLES = new Set(['owner', 'admin', 'manager', 'cashier']);
const READ_ROLES = new Set([...COMMAND_ROLES, 'viewer']);

function required(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(field + '_required');
  return value.trim();
}

function sameId(left, right) {
  return String(left || '').toLowerCase() === String(right || '').toLowerCase();
}

export function toSupabaseSyncChange(command, context) {
  if (!command || typeof command !== 'object') throw new TypeError('sync_command_required');
  const storeId = required(context?.storeId, 'context_store_id');
  const deviceId = required(context?.deviceId, 'context_device_id');
  const userId = required(context?.userId, 'context_user_id');
  if (!sameId(command.storeId, storeId)) throw new Error('sync_command_store_mismatch');
  if (!sameId(command.deviceId, deviceId)) throw new Error('sync_command_device_mismatch');
  if (!sameId(command.actorId, userId)) throw new Error('sync_command_actor_mismatch');
  if (!SUPPORTED_ENTITIES.has(command.entityType)) throw new TypeError('unsupported_sync_entity');
  if (!['insert', 'update', 'delete'].includes(command.operation)) throw new TypeError('invalid_sync_operation');
  if (!command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload)) {
    throw new TypeError('sync_payload_must_be_object');
  }
  if (!sameId(command.payload.id, command.entityId) ||
      !sameId(command.payload.store_id, storeId)) {
    throw new Error('sync_payload_identity_mismatch');
  }
  if (['stock_commands', 'payment_commands', 'independent_payment_commands', 'staff_transaction_commands', 'staff_personal_expense_commands'].includes(command.entityType) &&
      (command.operation !== 'insert' || command.baseRevision !== 0)) {
    throw new Error('command_entity_must_be_insert_with_zero_revision');
  }
  if (command.entityType === 'stock_commands' && !sameId(command.entityId, command.commandId)) {
    throw new Error('stock_command_id_must_match_idempotency_key');
  }
  const envelope = {
    entity_table: command.entityType,
    entity_id: command.entityId,
    operation: command.operation,
    idempotency_key: command.commandId,
    base_revision: command.baseRevision,
    payload: command.payload
  };
  if (command.entityType === 'stock_commands') {
    if (!Number.isSafeInteger(command.stockSequence) || command.stockSequence < 1) {
      throw new Error('stock_command_sequence_required');
    }
    let basis;
    try {
      basis = createStockBasis(command.stockBasis);
    } catch {
      throw new Error('stock_command_basis_required');
    }
    if (basis.products.length !== 1 ||
        basis.products[0].product_id !== String(command.payload.product_id || '').toLowerCase()) {
      throw new Error('stock_command_basis_product_mismatch');
    }
    envelope.device_sequence = command.stockSequence;
    envelope.stock_basis = basis;
  }
  return Object.freeze(envelope);
}

function assertContext(context) {
  required(context?.storeId, 'context_store_id');
  required(context?.deviceId, 'context_device_id');
  required(context?.userId, 'context_user_id');
  if (!READ_ROLES.has(context.role)) throw new Error('store_role_cannot_sync');
}

async function pushBatch({ supabase, context, commands, queue, queueOptions, processInbox }) {
  const changes = commands.map(command => toSupabaseSyncChange(command, context));
  for (const command of commands) {
    await queue.markSyncCommandSending(command.commandId, queueOptions);
  }

  const { data: received, error: receiveError } = await supabase.rpc('receive_sync_batch', {
    p_store_id: context.storeId,
    p_device_id: context.deviceId,
    p_changes: changes
  });
  if (receiveError) throw receiveError;

  let processed = null;
  if (processInbox && MANAGER_ROLES.has(context.role)) {
    const { data, error } = await supabase.rpc('process_sync_inbox_batch', {
      p_store_id: context.storeId,
      p_limit: Math.min(100, Math.max(commands.length, 1))
    });
    if (error) throw error;
    processed = data;
  }

  const commandIds = commands.map(command => command.commandId);
  const { data: inboxRows, error: inboxError } = await supabase
    .from('sync_inbox')
    .select('id, idempotency_key, status, result')
    .eq('store_id', context.storeId)
    .eq('device_id', context.deviceId)
    .in('idempotency_key', commandIds);
  if (inboxError) throw inboxError;

  const inbox = inboxRows || [];
  const conflicted = inbox.filter(row => row.status === 'conflict');
  let conflictRows = [];
  if (conflicted.length) {
    const { data, error } = await supabase
      .from('sync_conflicts')
      .select('id, inbox_id, entity_table, entity_id, base_revision, server_revision, client_payload, server_payload, status')
      .in('inbox_id', conflicted.map(row => row.id));
    if (error) throw error;
    conflictRows = data || [];
  }

  const commandById = new Map(commands.map(command => [command.commandId, command]));
  const inboxByKey = new Map(inbox.map(row => [row.idempotency_key, row]));
  const conflictByInbox = new Map(conflictRows.map(row => [row.inbox_id, row]));
  const outcomes = [];

  for (const command of commands) {
    const row = inboxByKey.get(command.commandId);
    if (!row) {
      outcomes.push({ commandId: command.commandId, status: 'unconfirmed' });
      continue;
    }
    if (row.status === 'applied') {
      await queue.acknowledgeSyncCommand(command.commandId, queueOptions);
      if (queue.markLocalEntitySynced) await queue.markLocalEntitySynced(command.commandId, queueOptions);
      outcomes.push({ commandId: command.commandId, status: 'applied' });
    } else if (row.status === 'conflict') {
      const conflict = conflictByInbox.get(row.id);
      if (conflict) {
        const localConflict = {
          conflictId: conflict.id,
          entityTable: conflict.entity_table,
          entityId: conflict.entity_id,
          baseRevision: conflict.base_revision,
          serverRevision: conflict.server_revision,
          clientPayload: conflict.client_payload,
          serverPayload: conflict.server_payload,
          status: conflict.status
        };
        await queue.recordSyncConflict(command.commandId, localConflict, queueOptions);
        if (queue.markLocalEntityConflict) await queue.markLocalEntityConflict(command.commandId, localConflict, queueOptions);
      }
      outcomes.push({ commandId: command.commandId, status: 'conflict', conflictId: conflict?.id || null });
    } else if (row.status === 'rejected') {
      const reason = row.result?.reason || row.result?.error_code || 'server_rejected';
      await queue.markSyncCommandFailed(command.commandId, reason, queueOptions);
      if (queue.markLocalEntityFailed) await queue.markLocalEntityFailed(command.commandId, reason, queueOptions);
      outcomes.push({ commandId: command.commandId, status: 'rejected' });
    } else {
      outcomes.push({ commandId: command.commandId, status: row.status || 'queued' });
    }
  }

  return Object.freeze({
    received: received?.received ?? commands.length,
    conflicts: received?.conflicts ?? conflicted.length,
    processed,
    outcomes: Object.freeze(outcomes)
  });
}

async function pullPages({ supabase, context, applyRemoteChanges, queue, queueOptions, maxPages, pageSize }) {
  if (typeof applyRemoteChanges !== 'function') {
    throw new TypeError('durable_remote_change_applier_required');
  }
  const saved = await queue.getSyncCursor(context.storeId, queueOptions);
  let cursor = Number(saved?.cursor ?? 0);
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('invalid_local_sync_cursor');

  let pageCount = 0;
  let changeCount = 0;
  let hasMore = true;

  while (hasMore && pageCount < maxPages) {
    const { data: page, error } = await supabase.rpc('pull_device_sync_page', {
      p_store_id: context.storeId,
      p_device_id: context.deviceId,
      p_after_revision: cursor,
      p_limit: pageSize
    });
    if (error) throw error;
    if (!page || !Array.isArray(page.changes) || !Number.isSafeInteger(Number(page.next_revision))) {
      throw new Error('invalid_sync_page_response');
    }

    if (page.changes.length) {
      await applyRemoteChanges(page.changes, context);
      changeCount += page.changes.length;
    }

    const nextRevision = Number(page.next_revision);
    if (nextRevision < cursor) throw new Error('server_sync_cursor_moved_backwards');

    const { error: ackError } = await supabase.rpc('ack_device_sync', {
      p_store_id: context.storeId,
      p_device_id: context.deviceId,
      p_last_revision: nextRevision
    });
    if (ackError) throw ackError;

    await queue.saveSyncCursor(context.storeId, nextRevision, queueOptions);
    cursor = nextRevision;
    pageCount += 1;
    hasMore = page.has_more === true;
  }

  return Object.freeze({ cursor, pageCount, changeCount, hasMore });
}

export async function syncWithSupabase({
  supabase,
  context,
  applyRemoteChanges,
  queue = {
    listSyncCommands,
    listCheckTransitionCommands,
    markCheckTransitionSending,
    acknowledgeCheckTransitionCommand,
    failCheckTransitionCommand,
    markSyncCommandSending,
    acknowledgeSyncCommand,
    recordSyncConflict,
    markSyncCommandFailed,
    getSyncCursor,
    saveSyncCursor,
    markLocalEntitySynced,
    markLocalEntityConflict,
    markLocalEntityFailed,
    getLocalEntity
  },
  db,
  batchSize = 50,
  maxPullPages = 5,
  pageSize = 500,
  processInbox = true
} = {}) {
  if (!supabase?.rpc || !supabase?.from) throw new TypeError('supabase_client_required');
  assertContext(context);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new RangeError('invalid_sync_batch_size');
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new RangeError('invalid_sync_page_size');
  if (!Number.isInteger(maxPullPages) || maxPullPages < 1 || maxPullPages > 50) throw new RangeError('invalid_max_pull_pages');

  const queueOptions = db ? { db } : {};
  const paymentReversalResults = [];
  if (MANAGER_ROLES.has(context.role) && queue.listPaymentReversalCommands) {
    const reversals = await queue.listPaymentReversalCommands({storeId:context.storeId}, queueOptions);
    for (const reversal of reversals) {
      if (!queue.markPaymentReversalSending || !queue.acknowledgePaymentReversalCommand) break;
      await queue.markPaymentReversalSending(reversal.commandId, queueOptions);
      const {data,error} = await supabase.rpc('reverse_invoice_payment_idempotent', {
        p_command_id: reversal.commandId,
        p_payment_id: reversal.paymentId,
        p_reason: reversal.reason
      });
      if (!error) {
        await queue.acknowledgePaymentReversalCommand(reversal.commandId,{result:data,...queueOptions});
        paymentReversalResults.push({commandId:reversal.commandId,status:'applied',result:data});
      } else if (error.code === '42883' || error.code === 'PGRST202') {
        paymentReversalResults.push({commandId:reversal.commandId,status:'awaiting_server_support'});
      } else if (['42501','22023','P0001','23514','23505'].includes(error.code)) {
        if (queue.failPaymentReversalCommand) await queue.failPaymentReversalCommand(reversal.commandId,error.message||error.code,queueOptions);
        paymentReversalResults.push({commandId:reversal.commandId,status:'failed'});
      } else {
        throw error;
      }
    }
  }
  const checkTransitionResults = [];
  if (MANAGER_ROLES.has(context.role) && queue.listCheckTransitionCommands) {
    const transitions = await queue.listCheckTransitionCommands({storeId:context.storeId}, queueOptions);
    for (const transition of transitions) {
      if (!queue.markCheckTransitionSending || !queue.acknowledgeCheckTransitionCommand) break;
      await queue.markCheckTransitionSending(transition.commandId, queueOptions);
      const {data,error} = await supabase.rpc('transition_check_idempotent', {
        p_command_id: transition.commandId,
        p_check_id: transition.checkId,
        p_new_status: transition.newStatus,
        p_cleared_at: transition.clearedAt
      });
      if (!error) {
        await queue.acknowledgeCheckTransitionCommand(transition.commandId,{result:data,...queueOptions});
        checkTransitionResults.push({commandId:transition.commandId,status:'applied'});
      } else if (error.code === '42883' || error.code === 'PGRST202') {
        // The staging RPC migration has not been installed yet. Keep the durable
        // command for a later sync and continue syncing unrelated accounting data.
        checkTransitionResults.push({commandId:transition.commandId,status:'awaiting_server_support'});
      } else if (['42501','22023','P0001','23514','23505'].includes(error.code)) {
        if (queue.failCheckTransitionCommand) {
          await queue.failCheckTransitionCommand(transition.commandId,error.message||error.code,queueOptions);
        }
        checkTransitionResults.push({commandId:transition.commandId,status:'failed'});
      } else {
        throw error;
      }
    }
  }
  const localCommands = await queue.listSyncCommands({
    storeId: context.storeId,
    statuses: ['pending', 'sending']
  }, queueOptions);
  const roleEligible = COMMAND_ROLES.has(context.role) ? localCommands : [];
  const pending = [];
  let deferredInvoicePaymentCommands = 0;
  let deferredUnsupportedCommands = 0;
  let deferredStockBasisCommands = 0;
  for (const command of roleEligible) {
    // New command contracts stay durable in the outbox until their matching
    // server RPC/inbox implementation is deployed. Never let one unsupported
    // command block unrelated accounting synchronization.
    if (!SUPPORTED_ENTITIES.has(command.entityType)) {
      deferredUnsupportedCommands += 1;
      continue;
    }
    if (command.entityType === 'stock_commands') {
      try {
        const basis = createStockBasis(command.stockBasis);
        if (basis.products.length !== 1 ||
            basis.products[0].product_id !== String(command.payload?.product_id || '').toLowerCase()) {
          throw new Error('stock_command_basis_product_mismatch');
        }
      } catch {
        // Preserve pre-contract commands locally; never guess their missing
        // predecessor chain or let them block unrelated accounting sync.
        deferredStockBasisCommands += 1;
        continue;
      }
    }
    if (command.entityType === 'payment_commands') {
      const invoiceId = command.payload?.invoice_id;
      const invoice = invoiceId ? await (queue.getLocalEntity || getLocalEntity)({
        storeId: context.storeId, entityTable: 'invoices', entityId: invoiceId
      }, queueOptions) : null;
      if (!['posted','partially_paid','settled'].includes(invoice?.payload?.status)) {
        deferredInvoicePaymentCommands += 1;
        continue;
      }
    }
    pending.push(command);
  }

  const pushes = [];
  for (let offset = 0; offset < pending.length; offset += batchSize) {
    pushes.push(await pushBatch({
      supabase,
      context,
      commands: pending.slice(offset, offset + batchSize),
      queue,
      queueOptions,
      processInbox
    }));
  }

  let backgroundInboxProcess = null;
  if (processInbox && MANAGER_ROLES.has(context.role) && pending.length === 0) {
    const { data, error } = await supabase.rpc('process_sync_inbox_batch', {
      p_store_id: context.storeId,
      p_limit: 100
    });
    if (error) throw error;
    backgroundInboxProcess = data;
  }

  const pull = await pullPages({
    supabase,
    context,
    applyRemoteChanges,
    queue,
    queueOptions,
    maxPages: maxPullPages,
    pageSize
  });

  return Object.freeze({
    paymentReversalResults: Object.freeze(paymentReversalResults),
    checkTransitionResults: Object.freeze(checkTransitionResults),
    pushedCommands: pending.length,
    skippedLocalCommands: localCommands.length - pending.length,
    deferredInvoicePaymentCommands,
    deferredUnsupportedCommands,
    deferredStockBasisCommands,
    pushBatches: Object.freeze(pushes),
    backgroundInboxProcess,
    pull
  });
}
