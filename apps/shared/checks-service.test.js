import test from 'node:test';
import assert from 'node:assert/strict';
import { transitionCheckStatus } from './checks-service.js';

const context={
  storeId:'a2b3c4d5-1111-4222-8333-123456789abc',
  role:'owner'
};
const checkId='d2b3c4d5-1111-4222-8333-123456789abc';

test('transitions a pending check through the protected server RPC',async()=>{
  const calls=[];
  const supabase={async rpc(name,args){calls.push({name,args});return {
    data:{check_id:checkId,status:'cleared',cleared_at:'2026-12-16T10:00:00.000Z'},error:null
  };}};
  const result=await transitionCheckStatus(context,{checkId,newStatus:'cleared'}, {supabase});
  assert.equal(result.status,'cleared');
  assert.equal(calls.length,1);
  assert.equal(calls[0].name,'transition_check');
  assert.deepEqual(calls[0].args,{
    p_check_id:checkId,p_new_status:'cleared',p_cleared_at:null
  });
});

test('sends an explicit valid cleared timestamp when supplied',async()=>{
  let args;
  const supabase={async rpc(_name,value){args=value;return {data:{status:'cleared'},error:null};}};
  await transitionCheckStatus(context,{
    checkId,newStatus:'cleared',clearedAt:'2026-12-16T10:30:00+03:30'
  },{supabase});
  assert.equal(args.p_cleared_at,'2026-12-16T07:00:00.000Z');
});

test('supports bounced, returned and cancelled terminal statuses',async()=>{
  for(const newStatus of ['bounced','returned','cancelled']){
    let args;
    const supabase={async rpc(_name,value){args=value;return {data:{status:newStatus},error:null};}};
    await transitionCheckStatus(context,{checkId,newStatus},{supabase});
    assert.equal(args.p_new_status,newStatus);
    assert.equal(args.p_cleared_at,null);
  }
});

test('blocks cashier and viewer roles before making a network request',async()=>{
  let called=false;
  const supabase={async rpc(){called=true;return {data:null,error:null};}};
  for(const role of ['cashier','viewer']){
    await assert.rejects(
      transitionCheckStatus({...context,role},{checkId,newStatus:'cleared'},{supabase}),
      /manager_role_required/
    );
  }
  assert.equal(called,false);
});

test('rejects invalid check statuses, missing identity and malformed clear times',async()=>{
  const supabase={async rpc(){return {data:null,error:null};}};
  await assert.rejects(transitionCheckStatus(context,{checkId,newStatus:'pending'},{supabase}),/check_status_invalid/);
  await assert.rejects(transitionCheckStatus(context,{checkId:' ',newStatus:'cleared'},{supabase}),/check_id_required/);
  await assert.rejects(transitionCheckStatus(context,{checkId,newStatus:'cleared',clearedAt:'yesterday'},{supabase}),/check_cleared_at_invalid/);
});

test('preserves server errors from the protected transition RPC',async()=>{
  const supabase={async rpc(){return {data:null,error:{code:'42501',message:'not_authorized'}};}};
  await assert.rejects(async()=>{
    try{await transitionCheckStatus(context,{checkId,newStatus:'cleared'},{supabase});}
    catch(error){assert.equal(error.code,'42501');assert.equal(error.cause.message,'not_authorized');throw error;}
  },/check_status_transition_failed/);
});
