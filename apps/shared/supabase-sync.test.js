import test from 'node:test';
import assert from 'node:assert/strict';
import { toSupabaseSyncChange, syncWithSupabase } from './supabase-sync.js';

const context = {
  userId: 'c2b3c4d5-1111-4222-8333-123456789abc',
  storeId: 'a2b3c4d5-1111-4222-8333-123456789abc',
  deviceId: 'b2b3c4d5-1111-4222-8333-123456789abc',
  role: 'owner'
};

const command = {
  commandId: '4a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
  storeId: context.storeId,
  deviceId: context.deviceId,
  actorId: context.userId,
  entityType: 'products',
  entityId: 'd2b3c4d5-1111-4222-8333-123456789abc',
  operation: 'insert',
  baseRevision: 0,
  createdAt: '2026-12-16T00:00:00.000Z',
  schemaVersion: 1,
  payload: {
    id: 'd2b3c4d5-1111-4222-8333-123456789abc',
    store_id: context.storeId,
    name: 'کالای آزمایشی'
  },
  status: 'pending',
  attempts: 0
};

function queueMock(commands = [command], cursor = 0) {
  const calls = [];
  return {
    calls,
    async listSyncCommands() { return commands; },
    async getLocalEntity() { return { payload: { status: 'posted' } }; },
    async markSyncCommandSending(id) { calls.push(['sending', id]); },
    async acknowledgeSyncCommand(id) { calls.push(['ack-command', id]); },
    async recordSyncConflict(id, conflict) { calls.push(['conflict', id, conflict]); },
    async markSyncCommandFailed(id, reason) { calls.push(['failed', id, reason]); },
    async getSyncCursor() { return { cursor }; },
    async saveSyncCursor(storeId, next) { calls.push(['save-cursor', storeId, next]); }
  };
}

function fakeSupabase({ inboxRows = [], pullPage = { next_revision: 0, has_more: false, changes: [] }, beforeAck } = {}) {
  const calls = [];
  return {
    calls,
    async rpc(name, args) {
      calls.push([name, args]);
      if (name === 'transition_check_idempotent') return {data:{check_id:args.p_check_id,status:args.p_new_status},error:null};
      if (name === 'reverse_invoice_payment_idempotent') return {data:{original_payment_id:args.p_payment_id,reversal_payment_id:'fa3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',status:'reversed'},error:null};
      if (name === 'receive_sync_batch') return { data: { received: args.p_changes.length, conflicts: 0 }, error: null };
      if (name === 'process_sync_inbox_batch') return { data: { processed: args.p_limit, applied: args.p_limit }, error: null };
      if (name === 'pull_device_sync_page') return { data: pullPage, error: null };
      if (name === 'ack_device_sync') {
        if (beforeAck) beforeAck();
        return { data: args.p_last_revision, error: null };
      }
      throw new Error('unexpected_rpc_' + name);
    },
    from(table) {
      const builder = {
        select() { return this; },
        eq() { return this; },
        in() { return this; },
        then(resolve, reject) {
          const data = table === 'sync_inbox' ? inboxRows : [];
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        }
      };
      return builder;
    }
  };
}

test('maps local commands to the exact public receive_sync_batch envelope', () => {
  const result = toSupabaseSyncChange(command, context);
  assert.deepEqual(result, {
    entity_table: 'products',
    entity_id: command.entityId,
    operation: 'insert',
    idempotency_key: command.commandId,
    base_revision: 0,
    payload: command.payload
  });
});

test('rejects mismatched store, device, actor, payload identity and unsupported entity', () => {
  assert.throws(() => toSupabaseSyncChange({ ...command, storeId: 'other' }, context), /store_mismatch/);
  assert.throws(() => toSupabaseSyncChange({ ...command, deviceId: 'other' }, context), /device_mismatch/);
  assert.throws(() => toSupabaseSyncChange({ ...command, actorId: 'other' }, context), /actor_mismatch/);
  assert.throws(() => toSupabaseSyncChange({ ...command, payload: { ...command.payload, id: 'other' } }, context), /payload_identity_mismatch/);
  assert.throws(() => toSupabaseSyncChange({ ...command, entityType: 'payments' }, context), /unsupported_sync_entity/);
});

test('maps product category mutations into the shared sync envelope', () => {
  const categoryId='5d3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10';
  const categoryCommand={
    ...command,
    commandId:'6d3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    entityType:'product_categories',
    entityId:categoryId,
    payload:{id:categoryId,store_id:context.storeId,name:'لباس',sort_order:0,deleted_at:null}
  };
  const envelope=toSupabaseSyncChange(categoryCommand,context);
  assert.equal(envelope.entity_table,'product_categories');
  assert.equal(envelope.entity_id,categoryId);
  assert.equal(envelope.payload.name,'لباس');
});

test('stock commands require their entity ID to equal the idempotency key', () => {
  const stockCommand = {
    ...command,
    entityType: 'stock_commands',
    entityId: command.commandId,
    stockSequence: 1,
    stockBasis: { version: 1, products: [{ product_id: 'd2b3c4d5-1111-4222-8333-123456789abc', base_stock_revision: 0, predecessor_invoice_ids: [], predecessor_stock_command_ids: [] }] },
    payload: { id: command.commandId, store_id: context.storeId, action: 'adjustment_in', product_id: 'd2b3c4d5-1111-4222-8333-123456789abc', quantity: 1 }
  };
  assert.equal(toSupabaseSyncChange(stockCommand, context).entity_table, 'stock_commands');
  assert.throws(() => toSupabaseSyncChange({ ...stockCommand, entityId: command.entityId, payload: { ...stockCommand.payload, id: command.entityId } }, context), /stock_command_id_must_match/);
});

test('transmits durable stock sequence and the exact product stock checkpoint in the sync envelope', () => {
  const stockCommand = {
    ...command,
    commandId: '5a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    entityType: 'stock_commands',
    entityId: '5a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    stockSequence: 7,
    stockBasis: { version: 1, products: [{ product_id: 'd2b3c4d5-1111-4222-8333-123456789abc', base_stock_revision: 5, predecessor_invoice_ids: [], predecessor_stock_command_ids: [] }] },
    payload: {
      id: '5a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
      store_id: context.storeId,
      action: 'adjustment_in',
      product_id: 'd2b3c4d5-1111-4222-8333-123456789abc',
      quantity: 2,
      unit_cost_toman: 120
    }
  };
  const wire = toSupabaseSyncChange(stockCommand, context);
  assert.equal(wire.device_sequence, 7);
  assert.deepEqual(wire.stock_basis, stockCommand.stockBasis);
  assert.equal(wire.payload.device_sequence, undefined);
  assert.equal(stockCommand.stockSequence, 7);
  assert.equal(wire.payload.action, 'adjustment_in');
  assert.throws(() => toSupabaseSyncChange({ ...stockCommand, stockSequence: undefined }, context), /stock_command_sequence_required/);
  assert.throws(() => toSupabaseSyncChange({ ...stockCommand, stockBasis: undefined }, context), /stock_command_basis_required/);
  assert.throws(() => toSupabaseSyncChange({
    ...stockCommand,
    stockBasis: { version: 1, product_id: stockCommand.payload.product_id, base_stock_revision: 0 }
  }, context), /stock_command_basis_required/);
});

test('pushes commands, processes inbox as owner, and records applied acknowledgement', async () => {
  const queue = queueMock();
  const supabase = fakeSupabase({
    inboxRows: [{ id: 'inbox-1', idempotency_key: command.commandId, status: 'applied', result: { status: 'applied' } }]
  });
  const result = await syncWithSupabase({
    supabase,
    context,
    queue,
    applyRemoteChanges: async () => {}
  });
  assert.equal(result.pushedCommands, 1);
  assert.equal(result.pushBatches[0].outcomes[0].status, 'applied');
  assert.ok(supabase.calls.some(call => call[0] === 'process_sync_inbox_batch'));
  assert.ok(queue.calls.some(call => call[0] === 'ack-command'));
  assert.ok(supabase.calls.some(call => call[0] === 'ack_device_sync'));
});

test('cashier queues commands but does not process the inbox', async () => {
  const queue = queueMock();
  const supabase = fakeSupabase({
    inboxRows: [{ id: 'inbox-1', idempotency_key: command.commandId, status: 'queued', result: null }]
  });
  const result = await syncWithSupabase({
    supabase,
    context: { ...context, role: 'cashier' },
    queue,
    applyRemoteChanges: async () => {}
  });
  assert.equal(result.pushBatches[0].outcomes[0].status, 'queued');
  assert.equal(supabase.calls.some(call => call[0] === 'process_sync_inbox_batch'), false);
  assert.equal(queue.calls.some(call => call[0] === 'ack-command'), false);
});

test('pull changes are durably applied before server acknowledgement', async () => {
  const queue = queueMock([]);
  let applied = false;
  const supabase = fakeSupabase({
    pullPage: {
      next_revision: 7,
      has_more: false,
      changes: [{ revision: 7, entity_table: 'products', entity_id: command.entityId }]
    },
    beforeAck: () => assert.equal(applied, true)
  });
  const result = await syncWithSupabase({
    supabase,
    context,
    queue,
    applyRemoteChanges: async changes => {
      assert.equal(changes.length, 1);
      applied = true;
    }
  });
  assert.equal(result.pull.cursor, 7);
  assert.ok(queue.calls.some(call => call[0] === 'save-cursor' && call[2] === 7));
});

test('does not acknowledge a pull page when local application fails', async () => {
  const queue = queueMock([]);
  const supabase = fakeSupabase({
    pullPage: { next_revision: 4, has_more: false, changes: [{ revision: 4 }] }
  });
  await assert.rejects(() => syncWithSupabase({
    supabase,
    context,
    queue,
    applyRemoteChanges: async () => { throw new Error('local_write_failed'); }
  }), /local_write_failed/);
  assert.equal(supabase.calls.some(call => call[0] === 'ack_device_sync'), false);
});

test('read-only viewer pulls changes but does not push local commands', async () => {
  const queue = queueMock([command]);
  const supabase = fakeSupabase();
  const result = await syncWithSupabase({
    supabase,
    context: { ...context, role: 'viewer' },
    queue,
    applyRemoteChanges: async () => {}
  });
  assert.equal(result.pushedCommands, 0);
  assert.equal(result.skippedLocalCommands, 1);
  assert.equal(supabase.calls.some(call => call[0] === 'receive_sync_batch'), false);
  assert.ok(supabase.calls.some(call => call[0] === 'pull_device_sync_page'));
});

test('requires a durable pull applier before any page can be acknowledged', async () => {
  const queue = queueMock([]);
  const supabase = fakeSupabase();
  await assert.rejects(() => syncWithSupabase({
    supabase, context, queue
  }), /durable_remote_change_applier_required/);
});


test('manager processes queued commands from other devices with an empty local outbox', async () => {
  const queue = queueMock([]);
  const supabase = fakeSupabase();
  const result = await syncWithSupabase({
    supabase,
    context,
    queue,
    applyRemoteChanges: async () => {}
  });
  assert.equal(result.pushedCommands, 0);
  assert.ok(result.backgroundInboxProcess);
  assert.ok(supabase.calls.some(call => call[0] === 'process_sync_inbox_batch'));
});


test('staff transaction commands use the dedicated append-only inbox path', () => {
  const staffCommand = {
    ...command,
    commandId: '5a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    entityType: 'staff_transaction_commands',
    entityId: '5a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    operation: 'insert',
    baseRevision: 0,
    payload: {
      id: '5a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
      store_id: context.storeId,
      staff_id: 'd2b3c4d5-1111-4222-8333-123456789abc',
      entry_type: 'salary',
      amount_toman: 1000,
      occurred_at: '2026-12-16T00:00:00.000Z',
      note: 'حقوق'
    }
  };
  const envelope = toSupabaseSyncChange(staffCommand, context);
  assert.equal(envelope.entity_table, 'staff_transaction_commands');
  assert.equal(envelope.operation, 'insert');
  assert.equal(envelope.base_revision, 0);
});


test('staff personal expense commands are sent through the dedicated inbox processor', () => {
  const personalExpense = {
    ...command,
    commandId: '6a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    entityType: 'staff_personal_expense_commands',
    entityId: '6a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    operation: 'insert',
    baseRevision: 0,
    payload: {
      id: '6a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
      store_id: context.storeId,
      staff_id: 'd2b3c4d5-1111-4222-8333-123456789abc',
      staff_name_snapshot: 'کارمند آزمایشی',
      title: 'هزینه شخصی',
      amount_toman: 500,
      occurred_at: '2026-12-16T00:00:00.000Z',
      notes: null
    }
  };
  const envelope = toSupabaseSyncChange(personalExpense, context);
  assert.equal(envelope.entity_table, 'staff_personal_expense_commands');
  assert.equal(envelope.operation, 'insert');
  assert.equal(envelope.base_revision, 0);
});


test('keeps unsupported durable command contracts queued without blocking supported sync', async () => {
  const stockPostIntent = {
    ...command,
    commandId: 'da3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    entityType: 'stock_post_intents',
    entityId: 'da3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    payload: {
      id: 'da3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
      store_id: context.storeId,
      device_id: context.deviceId,
      invoice_id: 'ea3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
      device_sequence: 1,
      stock_basis: { version: 1, products: [] }
    }
  };
  const legacyStockCommand = {
    ...command,
    commandId: 'fa3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    entityType: 'stock_commands',
    entityId: 'fa3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    stockSequence: 2,
    stockBasis: { version: 1, product_id: 'd2b3c4d5-1111-4222-8333-123456789abc', base_stock_revision: 0 },
    payload: {
      id: 'fa3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
      store_id: context.storeId,
      action: 'adjustment_in',
      product_id: 'd2b3c4d5-1111-4222-8333-123456789abc',
      quantity: 1,
      unit_cost_toman: 10
    }
  };
  const queue = queueMock([stockPostIntent, legacyStockCommand, command]);
  const supabase = fakeSupabase({
    inboxRows: [{ id: 'inbox-1', idempotency_key: command.commandId, status: 'applied', result: { status: 'applied' } }]
  });
  const result = await syncWithSupabase({
    supabase, context, queue, applyRemoteChanges: async () => {}
  });
  const receive = supabase.calls.find(([name]) => name === 'receive_sync_batch');
  assert.equal(result.pushedCommands, 1);
  assert.equal(result.deferredUnsupportedCommands, 1);
  assert.equal(result.deferredStockBasisCommands, 1);
  assert.equal(result.skippedLocalCommands, 2);
  assert.equal(receive[1].p_changes.length, 1);
  assert.equal(receive[1].p_changes[0].entity_table, 'products');
  assert.equal(queue.calls.some(([name, id]) => name === 'sending' && id === stockPostIntent.commandId), false);
  assert.equal(queue.calls.some(([name, id]) => name === 'sending' && id === legacyStockCommand.commandId), false);
});

test('defers invoice payment commands while their invoice is still a draft', async () => {
  const payment = {
    ...command,
    commandId: '7a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    entityType: 'payment_commands',
    entityId: '8a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    payload: {
      id: '8a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
      store_id: context.storeId,
      invoice_id: '9a3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
      payment_kind: 'receipt',
      method: 'cash',
      amount_toman: 1000,
      paid_at: '2026-12-16T00:00:00.000Z',
      is_cleared: true
    }
  };
  const queue = queueMock([payment]);
  queue.getLocalEntity = async () => ({ payload: { status: 'draft' } });
  const supabase = fakeSupabase();
  const result = await syncWithSupabase({ supabase, context, queue, applyRemoteChanges: async () => {} });
  assert.equal(result.deferredInvoicePaymentCommands, 1);
  assert.equal(supabase.calls.some(([name]) => name === 'receive_sync_batch'), false);
});

test('releases invoice payment commands after the invoice is posted', async () => {
  const payment = {
    ...command,
    commandId: 'aa3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    entityType: 'payment_commands',
    entityId: 'ba3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    payload: {
      id: 'ba3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
      store_id: context.storeId,
      invoice_id: 'ca3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
      payment_kind: 'receipt',
      method: 'cash',
      amount_toman: 1000,
      paid_at: '2026-12-16T00:00:00.000Z',
      is_cleared: true
    }
  };
  const queue = queueMock([payment]);
  queue.getLocalEntity = async () => ({ payload: { status: 'posted' } });
  const supabase = fakeSupabase();
  const result = await syncWithSupabase({ supabase, context, queue, applyRemoteChanges: async () => {} });
  const receive = supabase.calls.find(([name]) => name === 'receive_sync_batch');
  assert.equal(result.deferredInvoicePaymentCommands, 0);
  assert.equal(receive[1].p_changes.length, 1);
  assert.equal(receive[1].p_changes[0].entity_table, 'payment_commands');
});


test('replays queued check transitions through the idempotent secure RPC before pull', async () => {
  const transition = {
    commandId:'da3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    storeId:context.storeId, deviceId:context.deviceId, actorId:context.userId,
    checkId:'ea3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    newStatus:'cleared', clearedAt:null, status:'pending'
  };
  const queue=queueMock([]);
  queue.listCheckTransitionCommands=async()=>[transition];
  queue.markCheckTransitionSending=async id=>queue.calls.push(['check-sending',id]);
  queue.acknowledgeCheckTransitionCommand=async(id,options)=>queue.calls.push(['check-ack',id,options.result]);
  queue.failCheckTransitionCommand=async(id,reason)=>queue.calls.push(['check-failed',id,reason]);
  const supabase=fakeSupabase();
  const result=await syncWithSupabase({supabase,context,queue,applyRemoteChanges:async()=>{}});
  assert.deepEqual(result.checkTransitionResults,[{commandId:transition.commandId,status:'applied'}]);
  assert.ok(supabase.calls.some(([name,args])=>name==='transition_check_idempotent'&&args.p_command_id===transition.commandId));
  assert.ok(queue.calls.some(([name])=>name==='check-ack'));
});

test('does not lose queued check transitions when staging RPC is not installed', async () => {
  const transition = {
    commandId:'fa3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    storeId:context.storeId, deviceId:context.deviceId, actorId:context.userId,
    checkId:'fb3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',
    newStatus:'bounced', clearedAt:null, status:'pending'
  };
  const queue=queueMock([]);
  queue.listCheckTransitionCommands=async()=>[transition];
  queue.markCheckTransitionSending=async()=>{};
  queue.acknowledgeCheckTransitionCommand=async()=>{throw new Error('must_not_acknowledge');};
  const supabase=fakeSupabase();
  const original=supabase.rpc.bind(supabase);
  supabase.rpc=async(name,args)=>{
    if(name==='transition_check_idempotent')return {data:null,error:{code:'42883',message:'function_not_found'}};
    return original(name,args);
  };
  const result=await syncWithSupabase({supabase,context,queue,applyRemoteChanges:async()=>{}});
  assert.equal(result.checkTransitionResults[0].status,'awaiting_server_support');
  assert.ok(supabase.calls.some(([name])=>name==='pull_device_sync_page'));
});


test('replays queued payment reversals through the idempotent secure RPC before pull',async()=>{
  const reversal={commandId:'da3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',storeId:context.storeId,deviceId:context.deviceId,actorId:context.userId,paymentId:'ea3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',reason:'ثبت اشتباه',status:'pending'};
  const queue=queueMock([]);
  queue.listPaymentReversalCommands=async()=>[reversal];
  queue.markPaymentReversalSending=async id=>queue.calls.push(['reversal-sending',id]);
  queue.acknowledgePaymentReversalCommand=async(id,options)=>queue.calls.push(['reversal-ack',id,options.result]);
  queue.failPaymentReversalCommand=async(id,reason)=>queue.calls.push(['reversal-failed',id,reason]);
  const supabase=fakeSupabase();
  const result=await syncWithSupabase({supabase,context,queue,applyRemoteChanges:async()=>{}});
  assert.equal(result.paymentReversalResults[0].status,'applied');
  assert.ok(supabase.calls.some(([name,args])=>name==='reverse_invoice_payment_idempotent'&&args.p_command_id===reversal.commandId));
  assert.ok(queue.calls.some(([name])=>name==='reversal-ack'));
});

test('retains queued payment reversals when the idempotent staging RPC is not installed',async()=>{
  const reversal={commandId:'fa3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',storeId:context.storeId,deviceId:context.deviceId,actorId:context.userId,paymentId:'fb3f6b6d-2f3d-4c87-9d8b-1e4f6c2a8b10',reason:'اصلاح سند',status:'pending'};
  const queue=queueMock([]);
  queue.listPaymentReversalCommands=async()=>[reversal];
  queue.markPaymentReversalSending=async()=>{};
  queue.acknowledgePaymentReversalCommand=async()=>{throw new Error('must_not_acknowledge');};
  const supabase=fakeSupabase();
  const original=supabase.rpc.bind(supabase);
  supabase.rpc=async(name,args)=>{
    if(name==='reverse_invoice_payment_idempotent')return {data:null,error:{code:'42883',message:'function_not_found'}};
    return original(name,args);
  };
  const result=await syncWithSupabase({supabase,context,queue,applyRemoteChanges:async()=>{}});
  assert.equal(result.paymentReversalResults[0].status,'awaiting_server_support');
  assert.ok(supabase.calls.some(([name])=>name==='pull_device_sync_page'));
});
