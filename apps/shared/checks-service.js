/**
 * Shared check register and online-only status transitions.
 * Check records are immutable; the server RPC owns every status transition.
 */
import { listLocalEntities } from './offline-repository.js';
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
  return Object.freeze(rows.map(row=>Object.freeze({
    ...row.payload,
    entityRevision:row.entityRevision,
    syncState:row.syncState,
    pendingSync:row.pendingSync,
    deleted:row.deleted
  })));
}

/**
 * A check can transition once from pending to a terminal state.
 * This is intentionally online-only: the RPC atomically updates settlement
 * and audit history. Cashier/viewer roles cannot change check status.
 */
export async function transitionCheckStatus(context,{
  checkId,newStatus,clearedAt=null
}={}, {supabase}={}) {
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
