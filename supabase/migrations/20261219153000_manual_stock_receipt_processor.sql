-- First server processor increment: manual-stock receipts only.
-- Invoice post/cancel receipts remain unsupported by intake and this processor.
-- This function uses the existing private manual-stock cores inside the same
-- transaction as receipt terminalization; authenticated clients never execute
-- those cores or access the receipt table directly.

create or replace function private.process_stock_operation_receipt_core(
  p_receipt_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_receipt public.stock_operation_receipts%rowtype;
  v_basis_product jsonb;
  v_product_id uuid;
  v_base_revision bigint;
  v_current_revision bigint;
  v_dependency_id uuid;
  v_dependency_status text;
  v_dependency_products uuid[];
  v_stock_dependencies uuid[] := array[]::uuid[];
  v_invoice_dependencies uuid[] := array[]::uuid[];
  v_change record;
  v_action text;
  v_quantity numeric;
  v_unit_cost bigint;
  v_notes text;
  v_result jsonb;
  v_error_state text;
  v_error_message text;
begin
  select * into v_receipt
  from public.stock_operation_receipts r
  where r.id = p_receipt_id
  for update;

  if not found then
    raise exception 'stock_receipt_not_found' using errcode = 'P0002';
  end if;

  if v_receipt.status <> 'queued' then
    return coalesce(v_receipt.result,jsonb_build_object(
      'receipt_id',v_receipt.id,'status',v_receipt.status,
      'error_code',v_receipt.error_code
    ));
  end if;

  if v_receipt.operation_kind <> 'manual_stock' then
    update public.stock_operation_receipts
    set status='rejected',processed_at=now(),
        error_code='stock_receipt_operation_kind_not_supported',
        result=jsonb_build_object('receipt_id',v_receipt.id,
          'status','rejected','error_code','stock_receipt_operation_kind_not_supported')
    where id=v_receipt.id;
    return (select result from public.stock_operation_receipts where id=v_receipt.id);
  end if;

  if not private.has_store_role(
    v_receipt.store_id,array['owner','admin','manager']::text[]
  ) then
    update public.stock_operation_receipts
    set status='rejected',processed_at=now(),
        error_code='stock_receipt_role_no_longer_authorized',
        result=jsonb_build_object('receipt_id',v_receipt.id,
          'status','rejected','error_code','stock_receipt_role_no_longer_authorized')
    where id=v_receipt.id;
    return (select result from public.stock_operation_receipts where id=v_receipt.id);
  end if;

  if not exists (
    select 1 from public.devices d
    where d.id=v_receipt.device_id
      and d.store_id=v_receipt.store_id
      and d.user_id=v_receipt.actor_user_id
      and d.deleted_at is null
  ) then
    update public.stock_operation_receipts
    set status='rejected',processed_at=now(),
        error_code='stock_receipt_device_no_longer_authorized',
        result=jsonb_build_object('receipt_id',v_receipt.id,
          'status','rejected','error_code','stock_receipt_device_no_longer_authorized')
    where id=v_receipt.id;
    return (select result from public.stock_operation_receipts where id=v_receipt.id);
  end if;

  v_basis_product := v_receipt.stock_basis->'products'->0;
  v_product_id := (v_basis_product->>'product_id')::uuid;
  v_base_revision := (v_basis_product->>'base_stock_revision')::bigint;
  v_action := v_receipt.payload->>'action';
  v_quantity := (v_receipt.payload->>'quantity')::numeric;
  v_unit_cost := case
    when v_receipt.payload->'unit_cost_toman' is null
      or jsonb_typeof(v_receipt.payload->'unit_cost_toman')='null'
    then null
    else (v_receipt.payload->>'unit_cost_toman')::bigint
  end;
  v_notes := v_receipt.payload->>'notes';

  -- Stable product lock is acquired before checking the server stock watermark.
  perform 1 from public.products p
  where p.id=v_product_id and p.store_id=v_receipt.store_id
    and p.deleted_at is null
  for update;
  if not found then
    update public.stock_operation_receipts
    set status='rejected',processed_at=now(),
        error_code='stock_receipt_product_not_found',
        result=jsonb_build_object('receipt_id',v_receipt.id,
          'status','rejected','error_code','stock_receipt_product_not_found')
    where id=v_receipt.id;
    return (select result from public.stock_operation_receipts where id=v_receipt.id);
  end if;

  -- Do not let a later command from this device overtake an earlier
  -- queued command that affects the same product, even if the client omitted
  -- that predecessor from its declared dependency list.
  if exists (
    select 1
    from public.stock_operation_receipts earlier
    where earlier.store_id=v_receipt.store_id
      and earlier.device_id=v_receipt.device_id
      and earlier.device_sequence < v_receipt.device_sequence
      and earlier.status='queued'
      and v_product_id = any(earlier.affected_product_ids)
  ) then
    return jsonb_build_object('receipt_id',v_receipt.id,
      'status','queued','deferred',true,
      'reason','earlier_device_stock_receipt_pending');
  end if;

  -- Resolve every explicitly declared stock-command predecessor.
  for v_dependency_id in
    select (value #>> '{}')::uuid
    from jsonb_array_elements(v_basis_product->'predecessor_stock_command_ids')
  loop
    select r.status,r.affected_product_ids
      into v_dependency_status,v_dependency_products
    from public.stock_operation_receipts r
    where r.store_id=v_receipt.store_id
      and r.command_id=v_dependency_id;

    if not found or v_dependency_status='queued' then
      return jsonb_build_object('receipt_id',v_receipt.id,
        'status','queued','deferred',true,
        'reason','stock_predecessor_pending',
        'predecessor_command_id',v_dependency_id);
    end if;
    if v_dependency_status <> 'applied' then
      update public.stock_operation_receipts
      set status='blocked',processed_at=now(),
          error_code='stock_predecessor_not_applied',
          result=jsonb_build_object('receipt_id',v_receipt.id,
            'status','blocked','error_code','stock_predecessor_not_applied',
            'predecessor_command_id',v_dependency_id)
      where id=v_receipt.id;
      return (select result from public.stock_operation_receipts where id=v_receipt.id);
    end if;
    if not (v_product_id = any(v_dependency_products)) then
      update public.stock_operation_receipts
      set status='rejected',processed_at=now(),
          error_code='stock_predecessor_product_mismatch',
          result=jsonb_build_object('receipt_id',v_receipt.id,
            'status','rejected','error_code','stock_predecessor_product_mismatch')
      where id=v_receipt.id;
      return (select result from public.stock_operation_receipts where id=v_receipt.id);
    end if;
    v_stock_dependencies := array_append(v_stock_dependencies,v_dependency_id);
  end loop;

  -- Invoice dependencies are reserved for the next protocol increment.
  for v_dependency_id in
    select (value #>> '{}')::uuid
    from jsonb_array_elements(v_basis_product->'predecessor_invoice_ids')
  loop
    select r.status,r.affected_product_ids
      into v_dependency_status,v_dependency_products
    from public.stock_operation_receipts r
    where r.store_id=v_receipt.store_id
      and r.entity_id=v_dependency_id
      and r.operation_kind in ('invoice_post','invoice_cancel');

    if not found or v_dependency_status='queued' then
      return jsonb_build_object('receipt_id',v_receipt.id,
        'status','queued','deferred',true,
        'reason','invoice_predecessor_pending',
        'predecessor_invoice_id',v_dependency_id);
    end if;
    if v_dependency_status <> 'applied' then
      update public.stock_operation_receipts
      set status='blocked',processed_at=now(),
          error_code='invoice_predecessor_not_applied',
          result=jsonb_build_object('receipt_id',v_receipt.id,
            'status','blocked','error_code','invoice_predecessor_not_applied',
            'predecessor_invoice_id',v_dependency_id)
      where id=v_receipt.id;
      return (select result from public.stock_operation_receipts where id=v_receipt.id);
    end if;
    if not (v_product_id = any(v_dependency_products)) then
      update public.stock_operation_receipts
      set status='rejected',processed_at=now(),
          error_code='invoice_predecessor_product_mismatch',
          result=jsonb_build_object('receipt_id',v_receipt.id,
            'status','rejected','error_code','invoice_predecessor_product_mismatch')
      where id=v_receipt.id;
      return (select result from public.stock_operation_receipts where id=v_receipt.id);
    end if;
    v_invoice_dependencies := array_append(v_invoice_dependencies,v_dependency_id);
  end loop;

  select coalesce(max(sc.revision),0)
    into v_current_revision
  from public.sync_changes sc
  where sc.store_id=v_receipt.store_id
    and sc.entity_table='stock_movements'
    and sc.payload->>'product_id'=v_product_id::text;

  if v_base_revision > v_current_revision then
    update public.stock_operation_receipts
    set status='conflict',processed_at=now(),
        error_code='stock_basis_revision_ahead_of_server',
        result=jsonb_build_object('receipt_id',v_receipt.id,
          'status','conflict','error_code','stock_basis_revision_ahead_of_server',
          'base_revision',v_base_revision,'server_revision',v_current_revision)
    where id=v_receipt.id;
    return (select result from public.stock_operation_receipts where id=v_receipt.id);
  end if;

  -- Every newer ledger event must be explained by an applied predecessor.
  for v_change in
    select sc.operation,sc.payload
    from public.sync_changes sc
    where sc.store_id=v_receipt.store_id
      and sc.entity_table='stock_movements'
      and sc.payload->>'product_id'=v_product_id::text
      and sc.revision>v_base_revision
    order by sc.revision
  loop
    if v_change.operation not in ('insert','update')
       or not (
         coalesce(v_change.payload->>'idempotency_key','') =
           any(select unnest(v_stock_dependencies)::text)
         or (
           v_change.payload->>'source_type' in ('invoice','invoice_reversal')
           and coalesce(v_change.payload->>'source_id','') =
             any(select unnest(v_invoice_dependencies)::text)
         )
       ) then
      update public.stock_operation_receipts
      set status='conflict',processed_at=now(),
          error_code='stock_basis_has_unaccounted_server_movement',
          result=jsonb_build_object('receipt_id',v_receipt.id,
            'status','conflict',
            'error_code','stock_basis_has_unaccounted_server_movement')
      where id=v_receipt.id;
      return (select result from public.stock_operation_receipts where id=v_receipt.id);
    end if;
  end loop;

  -- The existing private cores retain all manual-stock validation and audit
  -- behavior. Their effects and receipt terminalization share this transaction.
  begin
    if v_action='opening' then
      v_result := private.set_opening_stock_core(
        v_receipt.store_id,v_product_id,v_quantity,v_unit_cost,
        v_receipt.device_id,v_receipt.command_id,v_notes
      );
    elsif v_action in ('adjustment_in','adjustment_out') then
      v_result := private.adjust_stock_core(
        v_receipt.store_id,v_product_id,
        case when v_action='adjustment_in' then 'in' else 'out' end,
        v_quantity,v_unit_cost,v_receipt.device_id,
        v_receipt.command_id,v_notes
      );
    else
      raise exception 'manual_stock_action_not_supported';
    end if;
  exception when others then
    get stacked diagnostics
      v_error_state = returned_sqlstate,
      v_error_message = message_text;
    update public.stock_operation_receipts
    set status='rejected',processed_at=now(),
        error_code='manual_stock_operation_rejected',
        result=jsonb_build_object('receipt_id',v_receipt.id,
          'status','rejected','error_code','manual_stock_operation_rejected',
          'sqlstate',v_error_state,'reason',v_error_message)
    where id=v_receipt.id;
    return (select result from public.stock_operation_receipts where id=v_receipt.id);
  end;

  update public.stock_operation_receipts
  set status='applied',processed_at=now(),
      result=jsonb_build_object('receipt_id',v_receipt.id,
        'status','applied','payload_hash',v_receipt.payload_hash,
        'stock_result',v_result)
  where id=v_receipt.id;

  return (select result from public.stock_operation_receipts where id=v_receipt.id);
end;
$function$;

revoke all on function private.process_stock_operation_receipt_core(uuid)
  from public,anon,authenticated;

create or replace function public.process_stock_operation_receipt(p_receipt_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_store_id uuid;
  v_receipt_actor uuid;
begin
  if v_actor is null then
    raise exception 'authentication_required' using errcode='28000';
  end if;
  select r.store_id,r.actor_user_id
    into v_store_id,v_receipt_actor
  from public.stock_operation_receipts r
  where r.id=p_receipt_id;
  if not found then
    raise exception 'stock_receipt_not_found' using errcode='P0002';
  end if;
  if v_receipt_actor is distinct from v_actor
     or not private.has_store_role(v_store_id,array['owner','admin','manager']::text[]) then
    raise exception 'stock_receipt_processing_not_authorized' using errcode='42501';
  end if;
  return private.process_stock_operation_receipt_core(p_receipt_id);
end;
$function$;

revoke all on function public.process_stock_operation_receipt(uuid)
  from public,anon,authenticated;
grant execute on function public.process_stock_operation_receipt(uuid)
  to authenticated;
