-- Authenticated, fail-closed intake for manual stock receipts.
-- This RPC persists a validated intent only. It never mutates stock.
-- Invoice post/cancel intake remains rejected until its own contract is implemented.

create or replace function public.submit_stock_operation_receipt(p_operation jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_store uuid;
  v_device uuid;
  v_command uuid;
  v_entity uuid;
  v_sequence bigint;
  v_payload jsonb;
  v_basis jsonb;
  v_products uuid[];
  v_basis_products uuid[] := array[]::uuid[];
  v_product uuid;
  v_item jsonb;
  v_value jsonb;
  v_canonical jsonb;
  v_hash text;
  v_hash_input bytea;
  v_existing public.stock_operation_receipts%rowtype;
  v_receipt_id uuid;
begin
  if v_actor is null then
    raise exception 'authentication_required' using errcode='28000';
  end if;

  if jsonb_typeof(p_operation) is distinct from 'object'
     or p_operation - array[
       'store_id','device_id','device_sequence','command_id',
       'operation_kind','entity_id','payload','affected_product_ids','stock_basis'
     ]::text[] <> '{}'::jsonb
     or not (p_operation ?& array[
       'store_id','device_id','device_sequence','command_id',
       'operation_kind','entity_id','payload','affected_product_ids','stock_basis'
     ]) then
    raise exception 'stock_receipt_envelope_invalid' using errcode='22023';
  end if;

  begin
    v_store := (p_operation->>'store_id')::uuid;
    v_device := (p_operation->>'device_id')::uuid;
    v_command := (p_operation->>'command_id')::uuid;
    v_entity := (p_operation->>'entity_id')::uuid;
    if jsonb_typeof(p_operation->'device_sequence') is distinct from 'number'
       or (p_operation->>'device_sequence') !~ '^[1-9][0-9]*$' then
      raise exception 'stock_receipt_sequence_invalid' using errcode='22023';
    end if;
    v_sequence := (p_operation->>'device_sequence')::bigint;
  exception when invalid_text_representation or numeric_value_out_of_range then
    raise exception 'stock_receipt_identity_invalid' using errcode='22023';
  end;

  if coalesce(p_operation->>'operation_kind','') <> 'manual_stock' then
    raise exception 'stock_receipt_operation_kind_not_yet_supported' using errcode='0A000';
  end if;
  v_payload := p_operation->'payload';
  v_basis := p_operation->'stock_basis';

  if not private.has_store_role(v_store,array['owner','admin','manager']::text[]) then
    raise exception 'stock_receipt_role_not_authorized' using errcode='42501';
  end if;
  if not exists (
    select 1 from public.devices d
    where d.id=v_device and d.store_id=v_store
      and d.user_id=v_actor and d.deleted_at is null
  ) then
    raise exception 'stock_receipt_device_not_owned' using errcode='42501';
  end if;

  if v_entity is distinct from v_command
     or jsonb_typeof(v_payload) is distinct from 'object'
     or v_payload - array['id','store_id','action','product_id','quantity','unit_cost_toman','notes']::text[] <> '{}'::jsonb
     or not (v_payload ?& array['id','store_id','action','product_id','quantity'])
     or (v_payload->>'id')::uuid is distinct from v_command
     or (v_payload->>'store_id')::uuid is distinct from v_store
     or coalesce(v_payload->>'action','') not in ('opening','adjustment_in','adjustment_out')
     or jsonb_typeof(v_payload->'quantity') is distinct from 'number'
     or (v_payload->>'quantity')::numeric <= 0
     or round((v_payload->>'quantity')::numeric,3) <> (v_payload->>'quantity')::numeric then
    raise exception 'manual_stock_payload_invalid' using errcode='22023';
  end if;

  if v_payload->>'action' in ('opening','adjustment_in') then
    if jsonb_typeof(v_payload->'unit_cost_toman') is distinct from 'number'
       or (v_payload->>'unit_cost_toman')::numeric < 0
       or (v_payload->>'unit_cost_toman')::numeric > 9007199254740991
       or trunc((v_payload->>'unit_cost_toman')::numeric) <> (v_payload->>'unit_cost_toman')::numeric then
      raise exception 'manual_stock_unit_cost_invalid' using errcode='22023';
    end if;
  elsif v_payload ? 'unit_cost_toman'
        and jsonb_typeof(v_payload->'unit_cost_toman') is distinct from 'null' then
    raise exception 'manual_stock_out_cost_must_be_calculated' using errcode='22023';
  end if;

  if v_payload ? 'notes' and jsonb_typeof(v_payload->'notes') not in ('string','null') then
    raise exception 'manual_stock_notes_invalid' using errcode='22023';
  end if;
  if length(coalesce(v_payload->>'notes','')) > 1000
     or (v_payload->>'action' <> 'opening' and length(btrim(coalesce(v_payload->>'notes',''))) = 0) then
    raise exception 'manual_stock_notes_invalid' using errcode='22023';
  end if;

  if jsonb_typeof(p_operation->'affected_product_ids') is distinct from 'array'
     or jsonb_array_length(p_operation->'affected_product_ids') <> 1 then
    raise exception 'stock_receipt_affected_products_invalid' using errcode='22023';
  end if;
  begin
    v_products := array[(p_operation->'affected_product_ids'->>0)::uuid];
  exception when invalid_text_representation then
    raise exception 'stock_receipt_affected_product_id_invalid' using errcode='22023';
  end;
  begin
    v_product := (v_payload->>'product_id')::uuid;
  exception when invalid_text_representation then
    raise exception 'manual_stock_product_id_invalid' using errcode='22023';
  end;
  if v_products[1] is distinct from v_product then
    raise exception 'stock_receipt_affected_products_do_not_match_operation' using errcode='22023';
  end if;

  if jsonb_typeof(v_basis) is distinct from 'object'
     or v_basis - array['version','products']::text[] <> '{}'::jsonb
     or v_basis->>'version' is distinct from '1'
     or jsonb_typeof(v_basis->'products') is distinct from 'array'
     or jsonb_array_length(v_basis->'products') <> 1 then
    raise exception 'stock_receipt_basis_invalid' using errcode='22023';
  end if;
  v_item := v_basis->'products'->0;
  if jsonb_typeof(v_item) is distinct from 'object'
     or v_item - array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids']::text[] <> '{}'::jsonb
     or v_item->>'product_id' is distinct from v_product::text
     or jsonb_typeof(v_item->'base_stock_revision') is distinct from 'number'
     or (v_item->>'base_stock_revision') !~ '^(0|[1-9][0-9]*)$'
     or jsonb_typeof(v_item->'predecessor_invoice_ids') is distinct from 'array'
     or jsonb_array_length(v_item->'predecessor_invoice_ids') <> 0
     or jsonb_typeof(v_item->'predecessor_stock_command_ids') is distinct from 'array' then
    raise exception 'stock_receipt_basis_product_invalid' using errcode='22023';
  end if;
  for v_value in select value from jsonb_array_elements(v_item->'predecessor_stock_command_ids') loop
    begin
      v_product := (v_value #>> '{}')::uuid;
    exception when invalid_text_representation then
      raise exception 'stock_receipt_predecessor_id_invalid' using errcode='22023';
    end;
    if v_product=v_command then
      raise exception 'stock_receipt_self_dependency_invalid' using errcode='22023';
    end if;
    v_basis_products := array_append(v_basis_products,v_product);
  end loop;

  if not exists (
    select 1 from public.products p
    where p.store_id=v_store and p.id=v_products[1] and p.deleted_at is null
  ) then
    raise exception 'stock_receipt_product_not_found' using errcode='22023';
  end if;

  v_canonical := jsonb_build_object(
    'store_id',v_store,'device_id',v_device,'actor_user_id',v_actor,
    'device_sequence',v_sequence,'command_id',v_command,
    'operation_kind','manual_stock','entity_id',v_entity,
    'payload',v_payload,'affected_product_ids',to_jsonb(v_products),
    'stock_basis',v_basis
  );
  v_hash_input := convert_to(v_canonical::text,'UTF8');
  if to_regprocedure('extensions.digest(bytea,text)') is not null then
    execute 'select encode(extensions.digest($1,$2),''hex'')'
      into v_hash using v_hash_input,'sha256';
  elsif to_regprocedure('public.digest(bytea,text)') is not null then
    execute 'select encode(public.digest($1,$2),''hex'')'
      into v_hash using v_hash_input,'sha256';
  else
    raise exception 'stock_receipt_sha256_unavailable';
  end if;

  select * into v_existing
  from public.stock_operation_receipts r
  where r.store_id=v_store and r.command_id=v_command;
  if found then
    if v_existing.device_id<>v_device
       or v_existing.actor_user_id<>v_actor
       or v_existing.device_sequence<>v_sequence
       or v_existing.operation_kind<>'manual_stock'
       or v_existing.entity_id<>v_entity
       or v_existing.payload<>v_payload
       or v_existing.payload_hash<>v_hash
       or v_existing.affected_product_ids<>v_products
       or v_existing.stock_basis<>v_basis then
      raise exception 'stock_receipt_idempotency_payload_mismatch' using errcode='22023';
    end if;
    return jsonb_build_object('receipt_id',v_existing.id,'status',v_existing.status,'duplicate',true,'payload_hash',v_existing.payload_hash);
  end if;

  insert into public.stock_operation_receipts(
    store_id,device_id,actor_user_id,device_sequence,command_id,
    operation_kind,entity_id,payload,payload_hash,affected_product_ids,stock_basis
  ) values (
    v_store,v_device,v_actor,v_sequence,v_command,
    'manual_stock',v_entity,v_payload,v_hash,v_products,v_basis
  ) on conflict do nothing returning id into v_receipt_id;

  if v_receipt_id is null then
    select * into v_existing from public.stock_operation_receipts r
    where r.store_id=v_store and r.command_id=v_command;
    if found then
      if v_existing.payload_hash<>v_hash then
        raise exception 'stock_receipt_idempotency_payload_mismatch' using errcode='22023';
      end if;
      return jsonb_build_object('receipt_id',v_existing.id,'status',v_existing.status,'duplicate',true,'payload_hash',v_existing.payload_hash);
    end if;
    raise exception 'stock_receipt_device_sequence_already_used' using errcode='23505';
  end if;

  return jsonb_build_object('receipt_id',v_receipt_id,'status','queued','duplicate',false,'payload_hash',v_hash);
end;
$function$;

revoke all on function public.submit_stock_operation_receipt(jsonb) from public, anon, authenticated;
grant execute on function public.submit_stock_operation_receipt(jsonb) to authenticated;
