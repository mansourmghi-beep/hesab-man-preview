
create or replace function private.set_opening_stock_core(
 p_store_id uuid,p_product_id uuid,p_quantity numeric,p_unit_cost_toman bigint,
 p_device_id uuid,p_idempotency_key uuid,p_notes text default null
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare
 v_user_id uuid:=auth.uid(); v_existing public.stock_movements%rowtype;
 v_product public.products%rowtype; v_movement_id uuid;
begin
 if v_user_id is null then raise exception 'authentication_required'; end if;
 if not private.has_store_role(p_store_id,array['owner','admin','manager']::text[]) then raise exception 'not_authorized'; end if;
 if p_quantity is null or p_quantity<=0 or p_quantity>999999999999 or round(p_quantity,3)<>p_quantity then raise exception 'invalid_opening_quantity'; end if;
 if p_unit_cost_toman is null or p_unit_cost_toman<0 then raise exception 'valid_opening_unit_cost_required'; end if;
 if p_idempotency_key is null then raise exception 'idempotency_key_required'; end if;
 if p_notes is not null and length(p_notes)>1000 then raise exception 'notes_too_long'; end if;
 if p_device_id is not null and not exists(select 1 from public.devices d where d.id=p_device_id and d.store_id=p_store_id and d.user_id=v_user_id and d.deleted_at is null) then raise exception 'device_not_authorized'; end if;

 select * into v_product from public.products where id=p_product_id and store_id=p_store_id and deleted_at is null for update;
 if not found then raise exception 'product_not_found'; end if;

 select * into v_existing from public.stock_movements where store_id=p_store_id and idempotency_key=p_idempotency_key;
 if found then
  if v_existing.product_id<>p_product_id or v_existing.movement_type<>'opening' or v_existing.quantity_delta<>p_quantity or v_existing.unit_cost_toman<>p_unit_cost_toman then raise exception 'idempotency_key_payload_mismatch'; end if;
  return jsonb_build_object('movement_id',v_existing.id,'status','already_recorded');
 end if;
 if exists(select 1 from public.stock_movements where store_id=p_store_id and product_id=p_product_id) then raise exception 'opening_stock_already_recorded'; end if;

 insert into public.stock_movements(store_id,product_id,movement_type,quantity_delta,unit_cost_toman,source_type,occurred_at,device_id,idempotency_key,notes,created_by)
 values(p_store_id,p_product_id,'opening',p_quantity,p_unit_cost_toman,'manual_opening',now(),p_device_id,p_idempotency_key,nullif(btrim(p_notes),''),v_user_id)
 returning id into v_movement_id;
 insert into public.audit_logs(store_id,actor_user_id,device_id,action,entity_table,entity_id,after_data)
 values(p_store_id,v_user_id,p_device_id,'opening_stock_recorded','stock_movements',v_movement_id,
 jsonb_build_object('product_id',p_product_id,'quantity',p_quantity,'unit_cost_toman',p_unit_cost_toman,'notes',nullif(btrim(p_notes),'')));
 return jsonb_build_object('movement_id',v_movement_id,'status','recorded');
end;
$function$;

create or replace function private.adjust_stock_core(
 p_store_id uuid,p_product_id uuid,p_direction text,p_quantity numeric,
 p_unit_cost_toman bigint,p_device_id uuid,p_idempotency_key uuid,p_notes text
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare
 v_user_id uuid:=auth.uid(); v_existing public.stock_movements%rowtype;
 v_product public.products%rowtype; v_current_qty numeric; v_current_value numeric;
 v_missing_cost_count bigint; v_cost bigint; v_delta numeric; v_type text; v_movement_id uuid;
begin
 if v_user_id is null then raise exception 'authentication_required'; end if;
 if not private.has_store_role(p_store_id,array['owner','admin','manager']::text[]) then raise exception 'not_authorized'; end if;
 if p_direction is null or p_direction not in ('in','out') then raise exception 'invalid_adjustment_direction'; end if;
 if p_quantity is null or p_quantity<=0 or p_quantity>999999999999 or round(p_quantity,3)<>p_quantity then raise exception 'invalid_adjustment_quantity'; end if;
 if p_idempotency_key is null then raise exception 'idempotency_key_required'; end if;
 if p_notes is null or length(btrim(p_notes))=0 or length(p_notes)>1000 then raise exception 'adjustment_reason_required'; end if;
 if p_direction='in' and (p_unit_cost_toman is null or p_unit_cost_toman<0) then raise exception 'valid_adjustment_in_unit_cost_required'; end if;
 if p_direction='out' and p_unit_cost_toman is not null then raise exception 'out_adjustment_cost_is_calculated'; end if;
 if p_device_id is not null and not exists(select 1 from public.devices d where d.id=p_device_id and d.store_id=p_store_id and d.user_id=v_user_id and d.deleted_at is null) then raise exception 'device_not_authorized'; end if;

 select * into v_product from public.products where id=p_product_id and store_id=p_store_id and deleted_at is null for update;
 if not found then raise exception 'product_not_found'; end if;

 select * into v_existing from public.stock_movements where store_id=p_store_id and idempotency_key=p_idempotency_key;
 if found then
  if v_existing.product_id<>p_product_id or v_existing.movement_type<>(case when p_direction='in' then 'adjustment_in' else 'adjustment_out' end) or abs(v_existing.quantity_delta)<>p_quantity then raise exception 'idempotency_key_payload_mismatch'; end if;
  return jsonb_build_object('movement_id',v_existing.id,'status','already_recorded');
 end if;

 select coalesce(sum(sm.quantity_delta),0),coalesce(sum(sm.quantity_delta*sm.unit_cost_toman),0),
 count(*) filter(where sm.unit_cost_toman is null)
 into v_current_qty,v_current_value,v_missing_cost_count
 from public.stock_movements sm where sm.store_id=p_store_id and sm.product_id=p_product_id and sm.deleted_at is null;

 if p_direction='in' then
  v_cost:=p_unit_cost_toman; v_delta:=p_quantity; v_type:='adjustment_in';
 else
  if v_current_qty<=0 then raise exception 'no_positive_stock_to_adjust_out'; end if;
  if p_quantity>v_current_qty then raise exception 'adjustment_exceeds_available_stock'; end if;
  if v_missing_cost_count>0 then raise exception 'cannot_value_stock_with_missing_cost_history'; end if;
  if v_current_value<0 then raise exception 'invalid_negative_inventory_value'; end if;
  v_cost:=round(v_current_value/v_current_qty)::bigint; v_delta:=-p_quantity; v_type:='adjustment_out';
 end if;

 insert into public.stock_movements(store_id,product_id,movement_type,quantity_delta,unit_cost_toman,source_type,occurred_at,device_id,idempotency_key,notes,created_by)
 values(p_store_id,p_product_id,v_type,v_delta,v_cost,'manual_adjustment',now(),p_device_id,p_idempotency_key,btrim(p_notes),v_user_id)
 returning id into v_movement_id;
 insert into public.audit_logs(store_id,actor_user_id,device_id,action,entity_table,entity_id,before_data,after_data)
 values(p_store_id,v_user_id,p_device_id,'stock_adjustment_recorded','stock_movements',v_movement_id,
 jsonb_build_object('stock_quantity_before',v_current_qty,'inventory_value_before_toman',v_current_value),
 jsonb_build_object('product_id',p_product_id,'direction',p_direction,'quantity',p_quantity,'unit_cost_toman',v_cost,'stock_quantity_after',v_current_qty+v_delta,'notes',btrim(p_notes)));
 return jsonb_build_object('movement_id',v_movement_id,'status','recorded','quantity_delta',v_delta,'unit_cost_toman',v_cost);
end;
$function$;

create or replace function public.set_opening_stock(
 p_store_id uuid,p_product_id uuid,p_quantity numeric,p_unit_cost_toman bigint,
 p_device_id uuid,p_idempotency_key uuid,p_notes text default null
) returns jsonb language sql security invoker set search_path='public','pg_temp'
as $function$
 select private.set_opening_stock_core(p_store_id,p_product_id,p_quantity,p_unit_cost_toman,p_device_id,p_idempotency_key,p_notes);
$function$;

create or replace function public.adjust_stock(
 p_store_id uuid,p_product_id uuid,p_direction text,p_quantity numeric,
 p_unit_cost_toman bigint,p_device_id uuid,p_idempotency_key uuid,p_notes text
) returns jsonb language sql security invoker set search_path='public','pg_temp'
as $function$
 select private.adjust_stock_core(p_store_id,p_product_id,p_direction,p_quantity,p_unit_cost_toman,p_device_id,p_idempotency_key,p_notes);
$function$;

revoke all on function private.set_opening_stock_core(uuid,uuid,numeric,bigint,uuid,uuid,text) from public,anon,authenticated;
revoke all on function private.adjust_stock_core(uuid,uuid,text,numeric,bigint,uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.set_opening_stock(uuid,uuid,numeric,bigint,uuid,uuid,text) from public,anon;
revoke all on function public.adjust_stock(uuid,uuid,text,numeric,bigint,uuid,uuid,text) from public,anon;
grant execute on function public.set_opening_stock(uuid,uuid,numeric,bigint,uuid,uuid,text) to authenticated;
grant execute on function public.adjust_stock(uuid,uuid,text,numeric,bigint,uuid,uuid,text) to authenticated;
