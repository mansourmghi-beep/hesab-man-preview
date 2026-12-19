
create or replace function private.apply_offline_stock_batch_core(
 p_store_id uuid,p_device_id uuid,p_commands jsonb
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare
 v_cmd jsonb; v_result jsonb; v_results jsonb:='[]'::jsonb; v_index integer:=0;
 v_action text; v_product_id uuid; v_qty numeric; v_cost bigint; v_key uuid; v_notes text;
begin
 if auth.uid() is null then raise exception 'authentication_required'; end if;
 if not private.has_store_role(p_store_id,array['owner','admin','manager']::text[]) then raise exception 'not_authorized'; end if;
 if p_device_id is null or not exists(select 1 from public.devices d where d.id=p_device_id and d.store_id=p_store_id and d.user_id=auth.uid() and d.deleted_at is null) then raise exception 'device_not_authorized'; end if;
 if jsonb_typeof(p_commands)<>'array' or jsonb_array_length(p_commands)<1 or jsonb_array_length(p_commands)>100 then raise exception 'commands_must_be_array_of_1_to_100'; end if;
 for v_cmd in select value from jsonb_array_elements(p_commands) loop
  v_index:=v_index+1;
  begin
   if jsonb_typeof(v_cmd)<>'object' or v_cmd-array['action','product_id','quantity','unit_cost_toman','idempotency_key','notes']::text[]<>'{}'::jsonb or not(v_cmd?&array['action','product_id','quantity','idempotency_key']) then raise exception 'invalid_command_shape'; end if;
   v_action:=v_cmd->>'action'; v_product_id:=(v_cmd->>'product_id')::uuid; v_qty:=(v_cmd->>'quantity')::numeric;
   v_key:=(v_cmd->>'idempotency_key')::uuid;
   v_cost:=case when v_cmd->>'unit_cost_toman' is null or v_cmd->>'unit_cost_toman'='null' then null else (v_cmd->>'unit_cost_toman')::bigint end;
   v_notes:=v_cmd->>'notes';
   if v_action='opening' then
    v_result:=private.set_opening_stock_core(p_store_id,v_product_id,v_qty,v_cost,p_device_id,v_key,v_notes);
   elsif v_action in ('adjustment_in','adjustment_out') then
    v_result:=private.adjust_stock_core(p_store_id,v_product_id,case when v_action='adjustment_in' then 'in' else 'out' end,v_qty,v_cost,p_device_id,v_key,v_notes);
   else raise exception 'unsupported_offline_stock_action'; end if;
   v_results:=v_results||jsonb_build_array(jsonb_build_object('index',v_index,'idempotency_key',v_key,'status',v_result->>'status','result',v_result));
  exception when others then
   v_results:=v_results||jsonb_build_array(jsonb_build_object('index',v_index,'idempotency_key',v_cmd->>'idempotency_key','status','rejected','error_code',sqlstate,'reason',sqlerrm));
  end;
 end loop;
 return jsonb_build_object('store_id',p_store_id,'device_id',p_device_id,'received',jsonb_array_length(p_commands),'results',v_results);
end;
$function$;
create or replace function public.apply_offline_stock_batch(p_store_id uuid,p_device_id uuid,p_commands jsonb)
returns jsonb language sql security invoker set search_path='public','pg_temp'
as $function$ select private.apply_offline_stock_batch_core(p_store_id,p_device_id,p_commands); $function$;
revoke all on function private.apply_offline_stock_batch_core(uuid,uuid,jsonb) from public,anon,authenticated;
revoke all on function public.apply_offline_stock_batch(uuid,uuid,jsonb) from public,anon;
grant execute on function public.apply_offline_stock_batch(uuid,uuid,jsonb) to authenticated;
