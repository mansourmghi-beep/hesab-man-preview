/**
 * Shared check register and online-only status transitions.
 * Check records are immutable; the server RPC owns every status transition.
 */
import { listLocalEntities } from './offline-repository.js';
import { enqueueCheckTransition, listCheckTransitionCommands, createSyncUuid } from './sync-queue.js';
import { getSupabaseClient } from './supabase-client.js';

const TERMINAL_STATUSES = new Set(['cleared','bounced','returned','cancelled']);
const MANAGER_ROLES = new Set(['owner','admin','manager']);

function requiredText(value, field) {
  const result=String(value??'').trim();
  if(!result)throw new TypeError(field+'_required');
  return result;
}
function storeId(context) {
  return requiredText(context?.storeId,'context_store_id');
}

export async function listChecks(context,{db,includeDeleted=false}={}) {
  const rows=await listLocalEntities({
    storeId:storeId(context),entityTable:'checks',includeDeleted
  },{db});
  const transitions=await listCheckTransitionCommands({storeId:storeId(context)}, {db});
  const pendingByCheck=new Map();
  for(const item of transitions) if(!pendingByCheck.has(String(item.checkId))) pendingByCheck.set(String(item.checkId),item);
  return Object.freeze(rows.map(row=>{
    const pending=pendingByCheck.get(String(row.payload?.id));
    return Object.freeze({
      ...row.payload,
      entityRevision:row.entityRevision,
      syncState:row.syncState,
      pendingSync:row.pendingSync,
      deleted:row.deleted,
      pendingTransitionStatus:pending?.newStatus||null,
      pendingTransitionState:pending?.status||null
    });
  }));
}

/**
 * A check can transition once from pending to a terminal state.
 * Offline requests are durably queued and shown as pending synchronization;
 * only the server RPC changes the financial settlement and audit history.
 */
export async function transitionCheckStatus(context,{
  checkId,newStatus,clearedAt=null
}={}, {supabase,db}={}) {
  storeId(context);
  if(!MANAGER_ROLES.has(context?.role))throw new Error('manager_role_required');
  const id=requiredText(checkId,'check_id');
  if(!TERMINAL_STATUSES.has(newStatus))throw new TypeError('check_status_invalid');
  let timestamp=null;
  if(newStatus==='cleared'&&clearedAt!=null){
    const value=requiredText(clearedAt,'check_cleared_at');
    const parsed=Date.parse(value);
    if(!Number.isFinite(parsed))throw new TypeError('check_cleared_at_invalid');
    timestamp=new Date(parsed).toISOString();
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (!context?.deviceId || !context?.userId) throw new Error('offline_check_transition_identity_required');
    const existing=(await listCheckTransitionCommands({storeId:context.storeId,checkId:id},{db})).find(item=>['pending','sending'].includes(item.status));
    if (existing) throw new Error('check_transition_already_queued');
    const checks=await listChecks(context,{db});
    const check=checks.find(item=>String(item.id)===id);
    if (!check) throw new Error('check_not_found_locally');
    if (check.status!=='pending') throw new Error('invalid_check_status_transition');
    const command=await enqueueCheckTransition({
      commandId:createSyncUuid(),
      storeId:context.storeId,
      deviceId:context.deviceId,
      actorId:context.userId,
      checkId:id,
      newStatus,
      clearedAt:timestamp,
      createdAt:new Date().toISOString()
    },{db});
    return Object.freeze({check_id:id,status:'pending',pending_status:newStatus,queued:true,command_id:command.commandId});
  }
  const client=supabase||await getSupabaseClient();
  if(!client||typeof client.rpc!=='function')throw new Error('authenticated_supabase_client_required');
  const {data,error}=await client.rpc('transition_check',{
    p_check_id:id,
    p_new_status:newStatus,
    p_cleared_at:timestamp
  });
  if(error){
    const wrapped=new Error('check_status_transition_failed');
    wrapped.cause=error;
    wrapped.code=error.code||null;
    throw wrapped;
  }
  return data;
}
