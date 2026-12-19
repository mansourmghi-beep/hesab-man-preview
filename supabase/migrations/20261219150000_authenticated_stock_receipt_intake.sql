-- Authenticated intake for immutable, server-owned stock operation receipts.
-- Intake persists intent only; it deliberately performs no stock or invoice mutation.

create or replace function public.submit_stock_operation_receipt(p_operation jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_store_id uuid;
  v_device_id uuid;
  v_command_id uuid;
  v_entity_id uuid;
  v_sequence bigint;
  v_kind text;
  v_payload jsonb;
  v_basis jsonb;
  v_canonical jsonb;
  v_hash text;
  v_hash_input bytea;
  v_affected uuid[];
  v_basis_products uuid[];
  v_expected uuid[];
  v_product uuid;
  v_item jsonb;
  v_value jsonb;
  v_seen uuid[];
  v_invoice_status text;
  v_action text;
  v_quantity numeric;
  v_cost numeric;
  v_receipt_id uuid;
  v_existing public.stock_operation_receipts%rowtype;
  v_inserted boolean := false;
begin
  if v_actor is null then
    raise exception 'authentication_required' using errcode='28000';
  end if;
  if jsonb_typeof(p_operation) is distinct from 'object'
     or p_operation - array[
       'store_id','device_id','device_sequence','command_id','operation_kind',
       'entity_id','payload','affected_product_ids','stock_basis'
     ]::text[] <> '{}'::jsonb
     or not (p_operation ?& array[
       'store_id','device_id','device_sequence','command_id','operation_kind',
       'entity_id','payload','affected_product_ids','stock_basis'
     ]) then
    raise exception 'stock_receipt_envelope_invalid' using errcode='22023';
  end if;

  if coalesce(p_operation->>'store_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or coalesce(p_operation->>'device_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or coalesce(p_operation->>'command_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or coalesce(p_operation->>'entity_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'stock_receipt_identity_invalid' using errcode='22023';
  end if;

  if jsonb_typeof(p_operation->'device_sequence') is distinct from 'number'
     or coalesce(p_operation->>'device_sequence','') !~ '^[1-9][0-9]*$'
     or (p_operation->>'device_sequence')::numeric > 9223372036854775807 then
    raise exception 'stock_receipt_sequence_invalid' using errcode='22023';
  end if;

  v_store_id := (p_operation->>'store_id')::uuid;
  v_device_id := (p_operation->>'device_id')::uuid;
  v_command_id := (p_operation->>'command_id')::uuid;
  v_entity_id := (p_operation->>'entity_id')::uuid;
  v_sequence := (p_operation->>'device_sequence')::bigint;
  v_kind := p_operation->>'operation_kind';
  v_payload := p_operation->'payload';
  v_basis := p_operation->'stock_basis';

  if v_kind is null or v_kind not in ('manual_stock','invoice_post','invoice_cancel') then
    raise exception 'stock_receipt_operation_kind_invalid' using errcode='22023';
  end if;
  if jsonb_typeof(v_payload) is distinct from 'object' then
    raise exception 'stock_receipt_payload_invalid' using errcode='22023';
  end if;
  if not private.has_store_role(v_store_id,array['owner','admin','manager']::text[]) then
    raise exception 'stock_receipt_role_not_authorized' using errcode='42501';
  end if;
  if not exists (
    select 1 from public.devices d
    where d.id=v_device_id and d.store_id=v_store_id
      and d.user_id=v_actor and d.deleted_at is null
  ) then
    raise exception 'stock_receipt_device_not_owned' using errcode='42501';
  end if;

  -- Resolve an exact retry before checking mutable invoice state. A receipt
  -- may already be applied, so a valid retry must remain idempotent afterwards.
  if jsonb_typeof(p_operation->'affected_product_ids') is distinct from 'array'
     or jsonb_array_length(p_operation->'affected_product_ids')=0
     or jsonb_array_length(p_operation->'affected_product_ids')>100 then
    raise exception 'stock_receipt_affected_products_invalid' using errcode='22023';
  end if;
  v_affected := array[]::uuid[];
  for v_value in select value from jsonb_array_elements(p_operation->'affected_product_ids') loop
    if jsonb_typeof(v_value) is distinct from 'string'
       or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}  if v_kind='manual_stock' then
    if v_entity_id is distinct from v_command_id
       or v_payload - array['id','store_id','action','product_id','quantity','unit_cost_toman','notes']::text[] <> '{}'::jsonb
       or not (v_payload ?& array['id','store_id','action','product_id','quantity'])
       or coalesce(v_payload->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} then
      raise exception 'manual_stock_payload_invalid' using errcode='22023';
    end if;
    v_action := v_payload->>'action';
    if v_action not in ('opening','adjustment_in','adjustment_out') then
      raise exception 'manual_stock_action_invalid' using errcode='22023';
    end if;
    if coalesce(v_payload->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_payload->'quantity') is distinct from 'number'
       or coalesce(v_payload->>'quantity','') !~ '^[0-9]+([.][0-9]{1,3})?$' then
      raise exception 'manual_stock_quantity_or_product_invalid' using errcode='22023';
    end if;
    v_product := (v_payload->>'product_id')::uuid;
    v_quantity := (v_payload->>'quantity')::numeric;
    if v_quantity<=0 or v_quantity>999999999999 then
      raise exception 'manual_stock_quantity_out_of_range' using errcode='22023';
    end if;
    if v_action in ('opening','adjustment_in') then
      if jsonb_typeof(v_payload->'unit_cost_toman') is distinct from 'number'
         or coalesce(v_payload->>'unit_cost_toman','') !~ '^(0|[1-9][0-9]*)$'
         or (v_payload->>'unit_cost_toman')::numeric > 9007199254740991 then
        raise exception 'manual_stock_unit_cost_invalid' using errcode='22023';
      end if;
    elsif v_payload ? 'unit_cost_toman' and jsonb_typeof(v_payload->'unit_cost_toman') is distinct from 'null' then
      raise exception 'manual_stock_adjustment_out_cost_must_be_server_calculated' using errcode='22023';
    end if;
    if v_payload ? 'notes' and (
      (jsonb_typeof(v_payload->'notes') is distinct from 'string' and jsonb_typeof(v_payload->'notes') is distinct from 'null')
      or length(v_payload->>'notes')>1000
      or (v_action<>'opening' and coalesce(length(btrim(v_payload->>'notes')),0)=0)
    ) then
      raise exception 'manual_stock_notes_invalid' using errcode='22023';
    end if;
    v_expected := array[v_product];
  elsif v_kind='invoice_post' then
    if v_payload - array['invoice_id']::text[] <> '{}'::jsonb
       or not (v_payload ? 'invoice_id')
       or coalesce(v_payload->>'invoice_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (v_payload->>'invoice_id')::uuid is distinct from v_entity_id then
      raise exception 'invoice_post_receipt_payload_invalid' using errcode='22023';
    end if;
    select i.status into v_invoice_status
    from public.invoices i
    where i.id=v_entity_id and i.store_id=v_store_id and i.deleted_at is null;
    if v_invoice_status is distinct from 'draft' then
      raise exception 'invoice_post_receipt_requires_draft' using errcode='22023';
    end if;
    select array_agg(distinct ii.product_id order by ii.product_id)
    into v_expected
    from public.invoice_items ii
    where ii.store_id=v_store_id and ii.invoice_id=v_entity_id and ii.deleted_at is null
      and ii.product_id is not null;
    if coalesce(cardinality(v_expected),0)=0
       or exists(select 1 from public.invoice_items ii where ii.store_id=v_store_id and ii.invoice_id=v_entity_id and ii.deleted_at is null and ii.product_id is null) then
      raise exception 'invoice_post_receipt_products_invalid' using errcode='22023';
    end if;
  else
    if v_payload - array['invoice_id','reason']::text[] <> '{}'::jsonb
       or not (v_payload ?& array['invoice_id','reason'])
       or coalesce(v_payload->>'invoice_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (v_payload->>'invoice_id')::uuid is distinct from v_entity_id
       or jsonb_typeof(v_payload->'reason') is distinct from 'string'
       or length(btrim(v_payload->>'reason'))=0
       or length(v_payload->>'reason')>1000 then
      raise exception 'invoice_cancel_receipt_payload_invalid' using errcode='22023';
    end if;
    select i.status into v_invoice_status
    from public.invoices i
    where i.id=v_entity_id and i.store_id=v_store_id and i.deleted_at is null;
    if v_invoice_status not in ('posted','partially_paid','settled') then
      raise exception 'invoice_cancel_receipt_requires_posted_invoice' using errcode='22023';
    end if;
    if exists(select 1 from public.payment_allocations pa where pa.store_id=v_store_id and pa.invoice_id=v_entity_id)
       or exists(select 1 from public.invoices ri where ri.store_id=v_store_id and ri.original_invoice_id=v_entity_id and ri.invoice_kind in ('sale_return','purchase_return') and ri.status in ('posted','partially_paid','settled') and ri.deleted_at is null) then
      raise exception 'invoice_cancel_receipt_financial_dependency_exists' using errcode='22023';
    end if;
    select array_agg(distinct sm.product_id order by sm.product_id)
    into v_expected
    from public.stock_movements sm
    where sm.store_id=v_store_id and sm.source_type='invoice'
      and sm.source_id=v_entity_id and sm.deleted_at is null;
    if coalesce(cardinality(v_expected),0)=0 then
      raise exception 'invoice_cancel_receipt_stock_movements_missing' using errcode='22023';
    end if;
  end if;

  if jsonb_typeof(p_operation->'affected_product_ids') is distinct from 'array'
     or jsonb_array_length(p_operation->'affected_product_ids')=0
     or jsonb_array_length(p_operation->'affected_product_ids')>100 then
    raise exception 'stock_receipt_affected_products_invalid' using errcode='22023';
  end if;
  v_affected := array[]::uuid[];
  for v_value in select value from jsonb_array_elements(p_operation->'affected_product_ids') loop
    if jsonb_typeof(v_value) is distinct from 'string'
       or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'stock_receipt_affected_product_id_invalid' using errcode='22023';
    end if;
    v_product := (v_value #>> '{}')::uuid;
    if v_product=any(v_affected) then
      raise exception 'stock_receipt_affected_product_duplicate' using errcode='22023';
    end if;
    v_affected := array_append(v_affected,v_product);
  end loop;
  if v_affected is distinct from v_expected then
    raise exception 'stock_receipt_affected_products_do_not_match_operation' using errcode='22023';
  end if;

  if not exists(
    select 1 from public.products p
    where p.store_id=v_store_id and p.deleted_at is null
      and p.id=any(v_affected)
    having count(*)=cardinality(v_affected)
  ) then
    raise exception 'stock_receipt_product_not_found' using errcode='22023';
  end if;

  -- Validate the complete version-1 per-product basis and its exact product set.
  if jsonb_typeof(v_basis) is distinct from 'object'
     or v_basis - array['version','products']::text[] <> '{}'::jsonb
     or not (v_basis ?& array['version','products'])
     or jsonb_typeof(v_basis->'version') is distinct from 'number'
     or v_basis->>'version' is distinct from '1'
     or jsonb_typeof(v_basis->'products') is distinct from 'array'
     or jsonb_array_length(v_basis->'products')<>cardinality(v_affected) then
    raise exception 'stock_receipt_basis_invalid' using errcode='22023';
  end if;

  v_basis_products := array[]::uuid[];
  for v_item in select value from jsonb_array_elements(v_basis->'products') loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or v_item - array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids']::text[] <> '{}'::jsonb
       or not (v_item ?& array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids'])
       or jsonb_typeof(v_item->'product_id') is distinct from 'string'
       or coalesce(v_item->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_item->'base_stock_revision') is distinct from 'number'
       or coalesce(v_item->>'base_stock_revision','') !~ '^(0|[1-9][0-9]*)$'
       or (v_item->>'base_stock_revision')::numeric>9007199254740991
       or jsonb_typeof(v_item->'predecessor_invoice_ids') is distinct from 'array'
       or jsonb_typeof(v_item->'predecessor_stock_command_ids') is distinct from 'array' then
      raise exception 'stock_receipt_basis_product_invalid' using errcode='22023';
    end if;
    v_product := (v_item->>'product_id')::uuid;
    if v_product=any(v_basis_products) then
      raise exception 'stock_receipt_basis_product_duplicate' using errcode='22023';
    end if;
    v_basis_products := array_append(v_basis_products,v_product);

    v_seen := array[]::uuid[];
    for v_value in select value from jsonb_array_elements(v_item->'predecessor_invoice_ids') loop
      if jsonb_typeof(v_value) is distinct from 'string'
         or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'stock_receipt_invoice_predecessor_invalid' using errcode='22023';
      end if;
      v_product := (v_value #>> '{}')::uuid;
      if v_product=any(v_seen) or (v_kind='invoice_post' and v_product=v_entity_id) then
        raise exception 'stock_receipt_invoice_predecessor_duplicate_or_self' using errcode='22023';
      end if;
      v_seen := array_append(v_seen,v_product);
    end loop;
    v_seen := array[]::uuid[];
    for v_value in select value from jsonb_array_elements(v_item->'predecessor_stock_command_ids') loop
      if jsonb_typeof(v_value) is distinct from 'string'
         or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'stock_receipt_stock_predecessor_invalid' using errcode='22023';
      end if;
      v_product := (v_value #>> '{}')::uuid;
      if v_product=any(v_seen) or v_product=v_command_id then
        raise exception 'stock_receipt_stock_predecessor_duplicate_or_self' using errcode='22023';
      end if;
      v_seen := array_append(v_seen,v_product);
    end loop;
  end loop;
  if v_basis_products is distinct from v_affected then
    raise exception 'stock_receipt_basis_products_do_not_match_operation' using errcode='22023';
  end if;

  insert into public.stock_operation_receipts(
    store_id,device_id,actor_user_id,device_sequence,command_id,
    operation_kind,entity_id,payload,payload_hash,affected_product_ids,stock_basis
  ) values (
    v_store_id,v_device_id,v_actor,v_sequence,v_command_id,
    v_kind,v_entity_id,v_payload,v_hash,v_affected,v_basis
  ) on conflict do nothing returning id into v_receipt_id;

  if v_receipt_id is null then
    select * into v_existing
    from public.stock_operation_receipts r
    where r.store_id=v_store_id and r.command_id=v_command_id;
    if found then
      if v_existing.device_id<>v_device_id
         or v_existing.actor_user_id<>v_actor
         or v_existing.device_sequence<>v_sequence
         or v_existing.operation_kind<>v_kind
         or v_existing.entity_id<>v_entity_id
         or v_existing.payload<>v_payload
         or v_existing.payload_hash<>v_hash
         or v_existing.affected_product_ids<>v_affected
         or v_existing.stock_basis<>v_basis then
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

       or (v_payload->>'id')::uuid is distinct from v_command_id
       or coalesce(v_payload->>'store_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} then
      raise exception 'manual_stock_payload_invalid' using errcode='22023';
    end if;
    v_action := v_payload->>'action';
    if v_action not in ('opening','adjustment_in','adjustment_out') then
      raise exception 'manual_stock_action_invalid' using errcode='22023';
    end if;
    if coalesce(v_payload->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_payload->'quantity') is distinct from 'number'
       or coalesce(v_payload->>'quantity','') !~ '^[0-9]+([.][0-9]{1,3})?$' then
      raise exception 'manual_stock_quantity_or_product_invalid' using errcode='22023';
    end if;
    v_product := (v_payload->>'product_id')::uuid;
    v_quantity := (v_payload->>'quantity')::numeric;
    if v_quantity<=0 or v_quantity>999999999999 then
      raise exception 'manual_stock_quantity_out_of_range' using errcode='22023';
    end if;
    if v_action in ('opening','adjustment_in') then
      if jsonb_typeof(v_payload->'unit_cost_toman') is distinct from 'number'
         or coalesce(v_payload->>'unit_cost_toman','') !~ '^(0|[1-9][0-9]*)$'
         or (v_payload->>'unit_cost_toman')::numeric > 9007199254740991 then
        raise exception 'manual_stock_unit_cost_invalid' using errcode='22023';
      end if;
    elsif v_payload ? 'unit_cost_toman' then
      raise exception 'manual_stock_adjustment_out_cost_must_be_server_calculated' using errcode='22023';
    end if;
    if v_payload ? 'notes' and (
      jsonb_typeof(v_payload->'notes') is distinct from 'string'
      or length(v_payload->>'notes')>1000
      or (v_action='adjustment_out' and length(btrim(v_payload->>'notes'))=0)
    ) then
      raise exception 'manual_stock_notes_invalid' using errcode='22023';
    end if;
    v_expected := array[v_product];
  elsif v_kind='invoice_post' then
    if v_payload - array['invoice_id']::text[] <> '{}'::jsonb
       or not (v_payload ? 'invoice_id')
       or coalesce(v_payload->>'invoice_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (v_payload->>'invoice_id')::uuid is distinct from v_entity_id then
      raise exception 'invoice_post_receipt_payload_invalid' using errcode='22023';
    end if;
    select i.status into v_invoice_status
    from public.invoices i
    where i.id=v_entity_id and i.store_id=v_store_id and i.deleted_at is null;
    if v_invoice_status is distinct from 'draft' then
      raise exception 'invoice_post_receipt_requires_draft' using errcode='22023';
    end if;
    select array_agg(distinct ii.product_id order by ii.product_id)
    into v_expected
    from public.invoice_items ii
    where ii.store_id=v_store_id and ii.invoice_id=v_entity_id and ii.deleted_at is null
      and ii.product_id is not null;
    if coalesce(cardinality(v_expected),0)=0
       or exists(select 1 from public.invoice_items ii where ii.store_id=v_store_id and ii.invoice_id=v_entity_id and ii.deleted_at is null and ii.product_id is null) then
      raise exception 'invoice_post_receipt_products_invalid' using errcode='22023';
    end if;
  else
    if v_payload - array['invoice_id','reason']::text[] <> '{}'::jsonb
       or not (v_payload ?& array['invoice_id','reason'])
       or coalesce(v_payload->>'invoice_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (v_payload->>'invoice_id')::uuid is distinct from v_entity_id
       or jsonb_typeof(v_payload->'reason') is distinct from 'string'
       or length(btrim(v_payload->>'reason'))=0
       or length(v_payload->>'reason')>1000 then
      raise exception 'invoice_cancel_receipt_payload_invalid' using errcode='22023';
    end if;
    select i.status into v_invoice_status
    from public.invoices i
    where i.id=v_entity_id and i.store_id=v_store_id and i.deleted_at is null;
    if v_invoice_status not in ('posted','partially_paid','settled') then
      raise exception 'invoice_cancel_receipt_requires_posted_invoice' using errcode='22023';
    end if;
    if exists(select 1 from public.payment_allocations pa where pa.store_id=v_store_id and pa.invoice_id=v_entity_id)
       or exists(select 1 from public.invoices ri where ri.store_id=v_store_id and ri.original_invoice_id=v_entity_id and ri.invoice_kind in ('sale_return','purchase_return') and ri.status in ('posted','partially_paid','settled') and ri.deleted_at is null) then
      raise exception 'invoice_cancel_receipt_financial_dependency_exists' using errcode='22023';
    end if;
    select array_agg(distinct sm.product_id order by sm.product_id)
    into v_expected
    from public.stock_movements sm
    where sm.store_id=v_store_id and sm.source_type='invoice'
      and sm.source_id=v_entity_id and sm.deleted_at is null;
    if coalesce(cardinality(v_expected),0)=0 then
      raise exception 'invoice_cancel_receipt_stock_movements_missing' using errcode='22023';
    end if;
  end if;

  if jsonb_typeof(p_operation->'affected_product_ids') is distinct from 'array'
     or jsonb_array_length(p_operation->'affected_product_ids')=0
     or jsonb_array_length(p_operation->'affected_product_ids')>100 then
    raise exception 'stock_receipt_affected_products_invalid' using errcode='22023';
  end if;
  v_affected := array[]::uuid[];
  for v_value in select value from jsonb_array_elements(p_operation->'affected_product_ids') loop
    if jsonb_typeof(v_value) is distinct from 'string'
       or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'stock_receipt_affected_product_id_invalid' using errcode='22023';
    end if;
    v_product := (v_value #>> '{}')::uuid;
    if v_product=any(v_affected) then
      raise exception 'stock_receipt_affected_product_duplicate' using errcode='22023';
    end if;
    v_affected := array_append(v_affected,v_product);
  end loop;
  if v_affected is distinct from v_expected then
    raise exception 'stock_receipt_affected_products_do_not_match_operation' using errcode='22023';
  end if;

  if not exists(
    select 1 from public.products p
    where p.store_id=v_store_id and p.deleted_at is null
      and p.id=any(v_affected)
    having count(*)=cardinality(v_affected)
  ) then
    raise exception 'stock_receipt_product_not_found' using errcode='22023';
  end if;

  -- Validate the complete version-1 per-product basis and its exact product set.
  if jsonb_typeof(v_basis) is distinct from 'object'
     or v_basis - array['version','products']::text[] <> '{}'::jsonb
     or not (v_basis ?& array['version','products'])
     or jsonb_typeof(v_basis->'version') is distinct from 'number'
     or v_basis->>'version' is distinct from '1'
     or jsonb_typeof(v_basis->'products') is distinct from 'array'
     or jsonb_array_length(v_basis->'products')<>cardinality(v_affected) then
    raise exception 'stock_receipt_basis_invalid' using errcode='22023';
  end if;

  v_basis_products := array[]::uuid[];
  for v_item in select value from jsonb_array_elements(v_basis->'products') loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or v_item - array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids']::text[] <> '{}'::jsonb
       or not (v_item ?& array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids'])
       or jsonb_typeof(v_item->'product_id') is distinct from 'string'
       or coalesce(v_item->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_item->'base_stock_revision') is distinct from 'number'
       or coalesce(v_item->>'base_stock_revision','') !~ '^(0|[1-9][0-9]*)$'
       or (v_item->>'base_stock_revision')::numeric>9007199254740991
       or jsonb_typeof(v_item->'predecessor_invoice_ids') is distinct from 'array'
       or jsonb_typeof(v_item->'predecessor_stock_command_ids') is distinct from 'array' then
      raise exception 'stock_receipt_basis_product_invalid' using errcode='22023';
    end if;
    v_product := (v_item->>'product_id')::uuid;
    if v_product=any(v_basis_products) then
      raise exception 'stock_receipt_basis_product_duplicate' using errcode='22023';
    end if;
    v_basis_products := array_append(v_basis_products,v_product);

    v_seen := array[]::uuid[];
    for v_value in select value from jsonb_array_elements(v_item->'predecessor_invoice_ids') loop
      if jsonb_typeof(v_value) is distinct from 'string'
         or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'stock_receipt_invoice_predecessor_invalid' using errcode='22023';
      end if;
      v_product := (v_value #>> '{}')::uuid;
      if v_product=any(v_seen) or (v_kind='invoice_post' and v_product=v_entity_id) then
        raise exception 'stock_receipt_invoice_predecessor_duplicate_or_self' using errcode='22023';
      end if;
      v_seen := array_append(v_seen,v_product);
    end loop;
    v_seen := array[]::uuid[];
    for v_value in select value from jsonb_array_elements(v_item->'predecessor_stock_command_ids') loop
      if jsonb_typeof(v_value) is distinct from 'string'
         or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'stock_receipt_stock_predecessor_invalid' using errcode='22023';
      end if;
      v_product := (v_value #>> '{}')::uuid;
      if v_product=any(v_seen) or v_product=v_command_id then
        raise exception 'stock_receipt_stock_predecessor_duplicate_or_self' using errcode='22023';
      end if;
      v_seen := array_append(v_seen,v_product);
    end loop;
  end loop;
  if v_basis_products is distinct from v_affected then
    raise exception 'stock_receipt_basis_products_do_not_match_operation' using errcode='22023';
  end if;

  v_canonical := jsonb_build_object(
    'store_id',v_store_id,'device_id',v_device_id,'actor_user_id',v_actor,
    'device_sequence',v_sequence,'command_id',v_command_id,
    'operation_kind',v_kind,'entity_id',v_entity_id,
    'payload',v_payload,'affected_product_ids',to_jsonb(v_affected),
    'stock_basis',v_basis
  );
  v_hash := encode(public.digest(convert_to(v_canonical::text,'UTF8'),'sha256'),'hex');

  select * into v_existing
  from public.stock_operation_receipts r
  where r.store_id=v_store_id and r.command_id=v_command_id;
  if found then
    if v_existing.device_id<>v_device_id
       or v_existing.actor_user_id<>v_actor
       or v_existing.device_sequence<>v_sequence
       or v_existing.operation_kind<>v_kind
       or v_existing.entity_id<>v_entity_id
       or v_existing.payload<>v_payload
       or v_existing.payload_hash<>v_hash
       or v_existing.affected_product_ids<>v_affected
       or v_existing.stock_basis<>v_basis then
      raise exception 'stock_receipt_idempotency_payload_mismatch' using errcode='22023';
    end if;
    return jsonb_build_object('receipt_id',v_existing.id,'status',v_existing.status,'duplicate',true,'payload_hash',v_existing.payload_hash);
  end if;

  insert into public.stock_operation_receipts(
    store_id,device_id,actor_user_id,device_sequence,command_id,
    operation_kind,entity_id,payload,payload_hash,affected_product_ids,stock_basis
  ) values (
    v_store_id,v_device_id,v_actor,v_sequence,v_command_id,
    v_kind,v_entity_id,v_payload,v_hash,v_affected,v_basis
  ) on conflict do nothing returning id into v_receipt_id;

  if v_receipt_id is null then
    select * into v_existing
    from public.stock_operation_receipts r
    where r.store_id=v_store_id and r.command_id=v_command_id;
    if found then
      if v_existing.device_id<>v_device_id
         or v_existing.actor_user_id<>v_actor
         or v_existing.device_sequence<>v_sequence
         or v_existing.operation_kind<>v_kind
         or v_existing.entity_id<>v_entity_id
         or v_existing.payload<>v_payload
         or v_existing.payload_hash<>v_hash
         or v_existing.affected_product_ids<>v_affected
         or v_existing.stock_basis<>v_basis then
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

       or (v_payload->>'store_id')::uuid is distinct from v_store_id then
      raise exception 'manual_stock_payload_invalid' using errcode='22023';
    end if;
    v_action := v_payload->>'action';
    if v_action not in ('opening','adjustment_in','adjustment_out') then
      raise exception 'manual_stock_action_invalid' using errcode='22023';
    end if;
    if coalesce(v_payload->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_payload->'quantity') is distinct from 'number'
       or coalesce(v_payload->>'quantity','') !~ '^[0-9]+([.][0-9]{1,3})?$' then
      raise exception 'manual_stock_quantity_or_product_invalid' using errcode='22023';
    end if;
    v_product := (v_payload->>'product_id')::uuid;
    v_quantity := (v_payload->>'quantity')::numeric;
    if v_quantity<=0 or v_quantity>999999999999 then
      raise exception 'manual_stock_quantity_out_of_range' using errcode='22023';
    end if;
    if v_action in ('opening','adjustment_in') then
      if jsonb_typeof(v_payload->'unit_cost_toman') is distinct from 'number'
         or coalesce(v_payload->>'unit_cost_toman','') !~ '^(0|[1-9][0-9]*)$'
         or (v_payload->>'unit_cost_toman')::numeric > 9007199254740991 then
        raise exception 'manual_stock_unit_cost_invalid' using errcode='22023';
      end if;
    elsif v_payload ? 'unit_cost_toman' then
      raise exception 'manual_stock_adjustment_out_cost_must_be_server_calculated' using errcode='22023';
    end if;
    if v_payload ? 'notes' and (
      jsonb_typeof(v_payload->'notes') is distinct from 'string'
      or length(v_payload->>'notes')>1000
      or (v_action='adjustment_out' and length(btrim(v_payload->>'notes'))=0)
    ) then
      raise exception 'manual_stock_notes_invalid' using errcode='22023';
    end if;
    v_expected := array[v_product];
  elsif v_kind='invoice_post' then
    if v_payload - array['invoice_id']::text[] <> '{}'::jsonb
       or not (v_payload ? 'invoice_id')
       or coalesce(v_payload->>'invoice_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (v_payload->>'invoice_id')::uuid is distinct from v_entity_id then
      raise exception 'invoice_post_receipt_payload_invalid' using errcode='22023';
    end if;
    select i.status into v_invoice_status
    from public.invoices i
    where i.id=v_entity_id and i.store_id=v_store_id and i.deleted_at is null;
    if v_invoice_status is distinct from 'draft' then
      raise exception 'invoice_post_receipt_requires_draft' using errcode='22023';
    end if;
    select array_agg(distinct ii.product_id order by ii.product_id)
    into v_expected
    from public.invoice_items ii
    where ii.store_id=v_store_id and ii.invoice_id=v_entity_id and ii.deleted_at is null
      and ii.product_id is not null;
    if coalesce(cardinality(v_expected),0)=0
       or exists(select 1 from public.invoice_items ii where ii.store_id=v_store_id and ii.invoice_id=v_entity_id and ii.deleted_at is null and ii.product_id is null) then
      raise exception 'invoice_post_receipt_products_invalid' using errcode='22023';
    end if;
  else
    if v_payload - array['invoice_id','reason']::text[] <> '{}'::jsonb
       or not (v_payload ?& array['invoice_id','reason'])
       or coalesce(v_payload->>'invoice_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (v_payload->>'invoice_id')::uuid is distinct from v_entity_id
       or jsonb_typeof(v_payload->'reason') is distinct from 'string'
       or length(btrim(v_payload->>'reason'))=0
       or length(v_payload->>'reason')>1000 then
      raise exception 'invoice_cancel_receipt_payload_invalid' using errcode='22023';
    end if;
    select i.status into v_invoice_status
    from public.invoices i
    where i.id=v_entity_id and i.store_id=v_store_id and i.deleted_at is null;
    if v_invoice_status not in ('posted','partially_paid','settled') then
      raise exception 'invoice_cancel_receipt_requires_posted_invoice' using errcode='22023';
    end if;
    if exists(select 1 from public.payment_allocations pa where pa.store_id=v_store_id and pa.invoice_id=v_entity_id)
       or exists(select 1 from public.invoices ri where ri.store_id=v_store_id and ri.original_invoice_id=v_entity_id and ri.invoice_kind in ('sale_return','purchase_return') and ri.status in ('posted','partially_paid','settled') and ri.deleted_at is null) then
      raise exception 'invoice_cancel_receipt_financial_dependency_exists' using errcode='22023';
    end if;
    select array_agg(distinct sm.product_id order by sm.product_id)
    into v_expected
    from public.stock_movements sm
    where sm.store_id=v_store_id and sm.source_type='invoice'
      and sm.source_id=v_entity_id and sm.deleted_at is null;
    if coalesce(cardinality(v_expected),0)=0 then
      raise exception 'invoice_cancel_receipt_stock_movements_missing' using errcode='22023';
    end if;
  end if;

  if jsonb_typeof(p_operation->'affected_product_ids') is distinct from 'array'
     or jsonb_array_length(p_operation->'affected_product_ids')=0
     or jsonb_array_length(p_operation->'affected_product_ids')>100 then
    raise exception 'stock_receipt_affected_products_invalid' using errcode='22023';
  end if;
  v_affected := array[]::uuid[];
  for v_value in select value from jsonb_array_elements(p_operation->'affected_product_ids') loop
    if jsonb_typeof(v_value) is distinct from 'string'
       or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'stock_receipt_affected_product_id_invalid' using errcode='22023';
    end if;
    v_product := (v_value #>> '{}')::uuid;
    if v_product=any(v_affected) then
      raise exception 'stock_receipt_affected_product_duplicate' using errcode='22023';
    end if;
    v_affected := array_append(v_affected,v_product);
  end loop;
  if v_affected is distinct from v_expected then
    raise exception 'stock_receipt_affected_products_do_not_match_operation' using errcode='22023';
  end if;

  if not exists(
    select 1 from public.products p
    where p.store_id=v_store_id and p.deleted_at is null
      and p.id=any(v_affected)
    having count(*)=cardinality(v_affected)
  ) then
    raise exception 'stock_receipt_product_not_found' using errcode='22023';
  end if;

  -- Validate the complete version-1 per-product basis and its exact product set.
  if jsonb_typeof(v_basis) is distinct from 'object'
     or v_basis - array['version','products']::text[] <> '{}'::jsonb
     or not (v_basis ?& array['version','products'])
     or jsonb_typeof(v_basis->'version') is distinct from 'number'
     or v_basis->>'version' is distinct from '1'
     or jsonb_typeof(v_basis->'products') is distinct from 'array'
     or jsonb_array_length(v_basis->'products')<>cardinality(v_affected) then
    raise exception 'stock_receipt_basis_invalid' using errcode='22023';
  end if;

  v_basis_products := array[]::uuid[];
  for v_item in select value from jsonb_array_elements(v_basis->'products') loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or v_item - array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids']::text[] <> '{}'::jsonb
       or not (v_item ?& array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids'])
       or jsonb_typeof(v_item->'product_id') is distinct from 'string'
       or coalesce(v_item->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_item->'base_stock_revision') is distinct from 'number'
       or coalesce(v_item->>'base_stock_revision','') !~ '^(0|[1-9][0-9]*)$'
       or (v_item->>'base_stock_revision')::numeric>9007199254740991
       or jsonb_typeof(v_item->'predecessor_invoice_ids') is distinct from 'array'
       or jsonb_typeof(v_item->'predecessor_stock_command_ids') is distinct from 'array' then
      raise exception 'stock_receipt_basis_product_invalid' using errcode='22023';
    end if;
    v_product := (v_item->>'product_id')::uuid;
    if v_product=any(v_basis_products) then
      raise exception 'stock_receipt_basis_product_duplicate' using errcode='22023';
    end if;
    v_basis_products := array_append(v_basis_products,v_product);

    v_seen := array[]::uuid[];
    for v_value in select value from jsonb_array_elements(v_item->'predecessor_invoice_ids') loop
      if jsonb_typeof(v_value) is distinct from 'string'
         or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'stock_receipt_invoice_predecessor_invalid' using errcode='22023';
      end if;
      v_product := (v_value #>> '{}')::uuid;
      if v_product=any(v_seen) or (v_kind='invoice_post' and v_product=v_entity_id) then
        raise exception 'stock_receipt_invoice_predecessor_duplicate_or_self' using errcode='22023';
      end if;
      v_seen := array_append(v_seen,v_product);
    end loop;
    v_seen := array[]::uuid[];
    for v_value in select value from jsonb_array_elements(v_item->'predecessor_stock_command_ids') loop
      if jsonb_typeof(v_value) is distinct from 'string'
         or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'stock_receipt_stock_predecessor_invalid' using errcode='22023';
      end if;
      v_product := (v_value #>> '{}')::uuid;
      if v_product=any(v_seen) or v_product=v_command_id then
        raise exception 'stock_receipt_stock_predecessor_duplicate_or_self' using errcode='22023';
      end if;
      v_seen := array_append(v_seen,v_product);
    end loop;
  end loop;
  if v_basis_products is distinct from v_affected then
    raise exception 'stock_receipt_basis_products_do_not_match_operation' using errcode='22023';
  end if;

  v_canonical := jsonb_build_object(
    'store_id',v_store_id,'device_id',v_device_id,'actor_user_id',v_actor,
    'device_sequence',v_sequence,'command_id',v_command_id,
    'operation_kind',v_kind,'entity_id',v_entity_id,
    'payload',v_payload,'affected_product_ids',to_jsonb(v_affected),
    'stock_basis',v_basis
  );
  v_hash := encode(public.digest(convert_to(v_canonical::text,'UTF8'),'sha256'),'hex');

  select * into v_existing
  from public.stock_operation_receipts r
  where r.store_id=v_store_id and r.command_id=v_command_id;
  if found then
    if v_existing.device_id<>v_device_id
       or v_existing.actor_user_id<>v_actor
       or v_existing.device_sequence<>v_sequence
       or v_existing.operation_kind<>v_kind
       or v_existing.entity_id<>v_entity_id
       or v_existing.payload<>v_payload
       or v_existing.payload_hash<>v_hash
       or v_existing.affected_product_ids<>v_affected
       or v_existing.stock_basis<>v_basis then
      raise exception 'stock_receipt_idempotency_payload_mismatch' using errcode='22023';
    end if;
    return jsonb_build_object('receipt_id',v_existing.id,'status',v_existing.status,'duplicate',true,'payload_hash',v_existing.payload_hash);
  end if;

  insert into public.stock_operation_receipts(
    store_id,device_id,actor_user_id,device_sequence,command_id,
    operation_kind,entity_id,payload,payload_hash,affected_product_ids,stock_basis
  ) values (
    v_store_id,v_device_id,v_actor,v_sequence,v_command_id,
    v_kind,v_entity_id,v_payload,v_hash,v_affected,v_basis
  ) on conflict do nothing returning id into v_receipt_id;

  if v_receipt_id is null then
    select * into v_existing
    from public.stock_operation_receipts r
    where r.store_id=v_store_id and r.command_id=v_command_id;
    if found then
      if v_existing.device_id<>v_device_id
         or v_existing.actor_user_id<>v_actor
         or v_existing.device_sequence<>v_sequence
         or v_existing.operation_kind<>v_kind
         or v_existing.entity_id<>v_entity_id
         or v_existing.payload<>v_payload
         or v_existing.payload_hash<>v_hash
         or v_existing.affected_product_ids<>v_affected
         or v_existing.stock_basis<>v_basis then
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
 then
      raise exception 'stock_receipt_affected_product_id_invalid' using errcode='22023';
    end if;
    v_product := (v_value #>> '{}')::uuid;
    if v_product=any(v_affected) then
      raise exception 'stock_receipt_affected_product_duplicate' using errcode='22023';
    end if;
    v_affected := array_append(v_affected,v_product);
  end loop;

  v_canonical := jsonb_build_object(
    'store_id',v_store_id,'device_id',v_device_id,'actor_user_id',v_actor,
    'device_sequence',v_sequence,'command_id',v_command_id,
    'operation_kind',v_kind,'entity_id',v_entity_id,
    'payload',v_payload,'affected_product_ids',to_jsonb(v_affected),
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
  where r.store_id=v_store_id and r.command_id=v_command_id;
  if found then
    if v_existing.device_id<>v_device_id
       or v_existing.actor_user_id<>v_actor
       or v_existing.device_sequence<>v_sequence
       or v_existing.operation_kind<>v_kind
       or v_existing.entity_id<>v_entity_id
       or v_existing.payload<>v_payload
       or v_existing.payload_hash<>v_hash
       or v_existing.affected_product_ids<>v_affected
       or v_existing.stock_basis<>v_basis then
      raise exception 'stock_receipt_idempotency_payload_mismatch' using errcode='22023';
    end if;
    return jsonb_build_object('receipt_id',v_existing.id,'status',v_existing.status,'duplicate',true,'payload_hash',v_existing.payload_hash);
  end if;

  -- Derive the affected product set from authoritative rows, never from the
  -- client's list alone. Invoice payloads carry only an invoice reference.
  if v_kind='manual_stock' then
    if v_entity_id is distinct from v_command_id
       or v_payload - array['id','store_id','action','product_id','quantity','unit_cost_toman','notes']::text[] <> '{}'::jsonb
       or not (v_payload ?& array['id','store_id','action','product_id','quantity'])
       or coalesce(v_payload->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} then
      raise exception 'manual_stock_payload_invalid' using errcode='22023';
    end if;
    v_action := v_payload->>'action';
    if v_action not in ('opening','adjustment_in','adjustment_out') then
      raise exception 'manual_stock_action_invalid' using errcode='22023';
    end if;
    if coalesce(v_payload->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_payload->'quantity') is distinct from 'number'
       or coalesce(v_payload->>'quantity','') !~ '^[0-9]+([.][0-9]{1,3})?$' then
      raise exception 'manual_stock_quantity_or_product_invalid' using errcode='22023';
    end if;
    v_product := (v_payload->>'product_id')::uuid;
    v_quantity := (v_payload->>'quantity')::numeric;
    if v_quantity<=0 or v_quantity>999999999999 then
      raise exception 'manual_stock_quantity_out_of_range' using errcode='22023';
    end if;
    if v_action in ('opening','adjustment_in') then
      if jsonb_typeof(v_payload->'unit_cost_toman') is distinct from 'number'
         or coalesce(v_payload->>'unit_cost_toman','') !~ '^(0|[1-9][0-9]*)$'
         or (v_payload->>'unit_cost_toman')::numeric > 9007199254740991 then
        raise exception 'manual_stock_unit_cost_invalid' using errcode='22023';
      end if;
    elsif v_payload ? 'unit_cost_toman' and jsonb_typeof(v_payload->'unit_cost_toman') is distinct from 'null' then
      raise exception 'manual_stock_adjustment_out_cost_must_be_server_calculated' using errcode='22023';
    end if;
    if v_payload ? 'notes' and (
      (jsonb_typeof(v_payload->'notes') is distinct from 'string' and jsonb_typeof(v_payload->'notes') is distinct from 'null')
      or length(v_payload->>'notes')>1000
      or (v_action<>'opening' and coalesce(length(btrim(v_payload->>'notes')),0)=0)
    ) then
      raise exception 'manual_stock_notes_invalid' using errcode='22023';
    end if;
    v_expected := array[v_product];
  elsif v_kind='invoice_post' then
    if v_payload - array['invoice_id']::text[] <> '{}'::jsonb
       or not (v_payload ? 'invoice_id')
       or coalesce(v_payload->>'invoice_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (v_payload->>'invoice_id')::uuid is distinct from v_entity_id then
      raise exception 'invoice_post_receipt_payload_invalid' using errcode='22023';
    end if;
    select i.status into v_invoice_status
    from public.invoices i
    where i.id=v_entity_id and i.store_id=v_store_id and i.deleted_at is null;
    if v_invoice_status is distinct from 'draft' then
      raise exception 'invoice_post_receipt_requires_draft' using errcode='22023';
    end if;
    select array_agg(distinct ii.product_id order by ii.product_id)
    into v_expected
    from public.invoice_items ii
    where ii.store_id=v_store_id and ii.invoice_id=v_entity_id and ii.deleted_at is null
      and ii.product_id is not null;
    if coalesce(cardinality(v_expected),0)=0
       or exists(select 1 from public.invoice_items ii where ii.store_id=v_store_id and ii.invoice_id=v_entity_id and ii.deleted_at is null and ii.product_id is null) then
      raise exception 'invoice_post_receipt_products_invalid' using errcode='22023';
    end if;
  else
    if v_payload - array['invoice_id','reason']::text[] <> '{}'::jsonb
       or not (v_payload ?& array['invoice_id','reason'])
       or coalesce(v_payload->>'invoice_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (v_payload->>'invoice_id')::uuid is distinct from v_entity_id
       or jsonb_typeof(v_payload->'reason') is distinct from 'string'
       or length(btrim(v_payload->>'reason'))=0
       or length(v_payload->>'reason')>1000 then
      raise exception 'invoice_cancel_receipt_payload_invalid' using errcode='22023';
    end if;
    select i.status into v_invoice_status
    from public.invoices i
    where i.id=v_entity_id and i.store_id=v_store_id and i.deleted_at is null;
    if v_invoice_status not in ('posted','partially_paid','settled') then
      raise exception 'invoice_cancel_receipt_requires_posted_invoice' using errcode='22023';
    end if;
    if exists(select 1 from public.payment_allocations pa where pa.store_id=v_store_id and pa.invoice_id=v_entity_id)
       or exists(select 1 from public.invoices ri where ri.store_id=v_store_id and ri.original_invoice_id=v_entity_id and ri.invoice_kind in ('sale_return','purchase_return') and ri.status in ('posted','partially_paid','settled') and ri.deleted_at is null) then
      raise exception 'invoice_cancel_receipt_financial_dependency_exists' using errcode='22023';
    end if;
    select array_agg(distinct sm.product_id order by sm.product_id)
    into v_expected
    from public.stock_movements sm
    where sm.store_id=v_store_id and sm.source_type='invoice'
      and sm.source_id=v_entity_id and sm.deleted_at is null;
    if coalesce(cardinality(v_expected),0)=0 then
      raise exception 'invoice_cancel_receipt_stock_movements_missing' using errcode='22023';
    end if;
  end if;

  if jsonb_typeof(p_operation->'affected_product_ids') is distinct from 'array'
     or jsonb_array_length(p_operation->'affected_product_ids')=0
     or jsonb_array_length(p_operation->'affected_product_ids')>100 then
    raise exception 'stock_receipt_affected_products_invalid' using errcode='22023';
  end if;
  v_affected := array[]::uuid[];
  for v_value in select value from jsonb_array_elements(p_operation->'affected_product_ids') loop
    if jsonb_typeof(v_value) is distinct from 'string'
       or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'stock_receipt_affected_product_id_invalid' using errcode='22023';
    end if;
    v_product := (v_value #>> '{}')::uuid;
    if v_product=any(v_affected) then
      raise exception 'stock_receipt_affected_product_duplicate' using errcode='22023';
    end if;
    v_affected := array_append(v_affected,v_product);
  end loop;
  if v_affected is distinct from v_expected then
    raise exception 'stock_receipt_affected_products_do_not_match_operation' using errcode='22023';
  end if;

  if not exists(
    select 1 from public.products p
    where p.store_id=v_store_id and p.deleted_at is null
      and p.id=any(v_affected)
    having count(*)=cardinality(v_affected)
  ) then
    raise exception 'stock_receipt_product_not_found' using errcode='22023';
  end if;

  -- Validate the complete version-1 per-product basis and its exact product set.
  if jsonb_typeof(v_basis) is distinct from 'object'
     or v_basis - array['version','products']::text[] <> '{}'::jsonb
     or not (v_basis ?& array['version','products'])
     or jsonb_typeof(v_basis->'version') is distinct from 'number'
     or v_basis->>'version' is distinct from '1'
     or jsonb_typeof(v_basis->'products') is distinct from 'array'
     or jsonb_array_length(v_basis->'products')<>cardinality(v_affected) then
    raise exception 'stock_receipt_basis_invalid' using errcode='22023';
  end if;

  v_basis_products := array[]::uuid[];
  for v_item in select value from jsonb_array_elements(v_basis->'products') loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or v_item - array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids']::text[] <> '{}'::jsonb
       or not (v_item ?& array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids'])
       or jsonb_typeof(v_item->'product_id') is distinct from 'string'
       or coalesce(v_item->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_item->'base_stock_revision') is distinct from 'number'
       or coalesce(v_item->>'base_stock_revision','') !~ '^(0|[1-9][0-9]*)$'
       or (v_item->>'base_stock_revision')::numeric>9007199254740991
       or jsonb_typeof(v_item->'predecessor_invoice_ids') is distinct from 'array'
       or jsonb_typeof(v_item->'predecessor_stock_command_ids') is distinct from 'array' then
      raise exception 'stock_receipt_basis_product_invalid' using errcode='22023';
    end if;
    v_product := (v_item->>'product_id')::uuid;
    if v_product=any(v_basis_products) then
      raise exception 'stock_receipt_basis_product_duplicate' using errcode='22023';
    end if;
    v_basis_products := array_append(v_basis_products,v_product);

    v_seen := array[]::uuid[];
    for v_value in select value from jsonb_array_elements(v_item->'predecessor_invoice_ids') loop
      if jsonb_typeof(v_value) is distinct from 'string'
         or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'stock_receipt_invoice_predecessor_invalid' using errcode='22023';
      end if;
      v_product := (v_value #>> '{}')::uuid;
      if v_product=any(v_seen) or (v_kind='invoice_post' and v_product=v_entity_id) then
        raise exception 'stock_receipt_invoice_predecessor_duplicate_or_self' using errcode='22023';
      end if;
      v_seen := array_append(v_seen,v_product);
    end loop;
    v_seen := array[]::uuid[];
    for v_value in select value from jsonb_array_elements(v_item->'predecessor_stock_command_ids') loop
      if jsonb_typeof(v_value) is distinct from 'string'
         or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'stock_receipt_stock_predecessor_invalid' using errcode='22023';
      end if;
      v_product := (v_value #>> '{}')::uuid;
      if v_product=any(v_seen) or v_product=v_command_id then
        raise exception 'stock_receipt_stock_predecessor_duplicate_or_self' using errcode='22023';
      end if;
      v_seen := array_append(v_seen,v_product);
    end loop;
  end loop;
  if v_basis_products is distinct from v_affected then
    raise exception 'stock_receipt_basis_products_do_not_match_operation' using errcode='22023';
  end if;

  v_canonical := jsonb_build_object(
    'store_id',v_store_id,'device_id',v_device_id,'actor_user_id',v_actor,
    'device_sequence',v_sequence,'command_id',v_command_id,
    'operation_kind',v_kind,'entity_id',v_entity_id,
    'payload',v_payload,'affected_product_ids',to_jsonb(v_affected),
    'stock_basis',v_basis
  );
  v_hash_input := convert_to(v_canonical::text,'UTF8');
  -- Supabase installations may place pgcrypto in either extensions or public.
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
  where r.store_id=v_store_id and r.command_id=v_command_id;
  if found then
    if v_existing.device_id<>v_device_id
       or v_existing.actor_user_id<>v_actor
       or v_existing.device_sequence<>v_sequence
       or v_existing.operation_kind<>v_kind
       or v_existing.entity_id<>v_entity_id
       or v_existing.payload<>v_payload
       or v_existing.payload_hash<>v_hash
       or v_existing.affected_product_ids<>v_affected
       or v_existing.stock_basis<>v_basis then
      raise exception 'stock_receipt_idempotency_payload_mismatch' using errcode='22023';
    end if;
    return jsonb_build_object('receipt_id',v_existing.id,'status',v_existing.status,'duplicate',true,'payload_hash',v_existing.payload_hash);
  end if;

  insert into public.stock_operation_receipts(
    store_id,device_id,actor_user_id,device_sequence,command_id,
    operation_kind,entity_id,payload,payload_hash,affected_product_ids,stock_basis
  ) values (
    v_store_id,v_device_id,v_actor,v_sequence,v_command_id,
    v_kind,v_entity_id,v_payload,v_hash,v_affected,v_basis
  ) on conflict do nothing returning id into v_receipt_id;

  if v_receipt_id is null then
    select * into v_existing
    from public.stock_operation_receipts r
    where r.store_id=v_store_id and r.command_id=v_command_id;
    if found then
      if v_existing.device_id<>v_device_id
         or v_existing.actor_user_id<>v_actor
         or v_existing.device_sequence<>v_sequence
         or v_existing.operation_kind<>v_kind
         or v_existing.entity_id<>v_entity_id
         or v_existing.payload<>v_payload
         or v_existing.payload_hash<>v_hash
         or v_existing.affected_product_ids<>v_affected
         or v_existing.stock_basis<>v_basis then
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

       or (v_payload->>'id')::uuid is distinct from v_command_id
       or coalesce(v_payload->>'store_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} then
      raise exception 'manual_stock_payload_invalid' using errcode='22023';
    end if;
    v_action := v_payload->>'action';
    if v_action not in ('opening','adjustment_in','adjustment_out') then
      raise exception 'manual_stock_action_invalid' using errcode='22023';
    end if;
    if coalesce(v_payload->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_payload->'quantity') is distinct from 'number'
       or coalesce(v_payload->>'quantity','') !~ '^[0-9]+([.][0-9]{1,3})?$' then
      raise exception 'manual_stock_quantity_or_product_invalid' using errcode='22023';
    end if;
    v_product := (v_payload->>'product_id')::uuid;
    v_quantity := (v_payload->>'quantity')::numeric;
    if v_quantity<=0 or v_quantity>999999999999 then
      raise exception 'manual_stock_quantity_out_of_range' using errcode='22023';
    end if;
    if v_action in ('opening','adjustment_in') then
      if jsonb_typeof(v_payload->'unit_cost_toman') is distinct from 'number'
         or coalesce(v_payload->>'unit_cost_toman','') !~ '^(0|[1-9][0-9]*)$'
         or (v_payload->>'unit_cost_toman')::numeric > 9007199254740991 then
        raise exception 'manual_stock_unit_cost_invalid' using errcode='22023';
      end if;
    elsif v_payload ? 'unit_cost_toman' then
      raise exception 'manual_stock_adjustment_out_cost_must_be_server_calculated' using errcode='22023';
    end if;
    if v_payload ? 'notes' and (
      jsonb_typeof(v_payload->'notes') is distinct from 'string'
      or length(v_payload->>'notes')>1000
      or (v_action='adjustment_out' and length(btrim(v_payload->>'notes'))=0)
    ) then
      raise exception 'manual_stock_notes_invalid' using errcode='22023';
    end if;
    v_expected := array[v_product];
  elsif v_kind='invoice_post' then
    if v_payload - array['invoice_id']::text[] <> '{}'::jsonb
       or not (v_payload ? 'invoice_id')
       or coalesce(v_payload->>'invoice_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (v_payload->>'invoice_id')::uuid is distinct from v_entity_id then
      raise exception 'invoice_post_receipt_payload_invalid' using errcode='22023';
    end if;
    select i.status into v_invoice_status
    from public.invoices i
    where i.id=v_entity_id and i.store_id=v_store_id and i.deleted_at is null;
    if v_invoice_status is distinct from 'draft' then
      raise exception 'invoice_post_receipt_requires_draft' using errcode='22023';
    end if;
    select array_agg(distinct ii.product_id order by ii.product_id)
    into v_expected
    from public.invoice_items ii
    where ii.store_id=v_store_id and ii.invoice_id=v_entity_id and ii.deleted_at is null
      and ii.product_id is not null;
    if coalesce(cardinality(v_expected),0)=0
       or exists(select 1 from public.invoice_items ii where ii.store_id=v_store_id and ii.invoice_id=v_entity_id and ii.deleted_at is null and ii.product_id is null) then
      raise exception 'invoice_post_receipt_products_invalid' using errcode='22023';
    end if;
  else
    if v_payload - array['invoice_id','reason']::text[] <> '{}'::jsonb
       or not (v_payload ?& array['invoice_id','reason'])
       or coalesce(v_payload->>'invoice_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (v_payload->>'invoice_id')::uuid is distinct from v_entity_id
       or jsonb_typeof(v_payload->'reason') is distinct from 'string'
       or length(btrim(v_payload->>'reason'))=0
       or length(v_payload->>'reason')>1000 then
      raise exception 'invoice_cancel_receipt_payload_invalid' using errcode='22023';
    end if;
    select i.status into v_invoice_status
    from public.invoices i
    where i.id=v_entity_id and i.store_id=v_store_id and i.deleted_at is null;
    if v_invoice_status not in ('posted','partially_paid','settled') then
      raise exception 'invoice_cancel_receipt_requires_posted_invoice' using errcode='22023';
    end if;
    if exists(select 1 from public.payment_allocations pa where pa.store_id=v_store_id and pa.invoice_id=v_entity_id)
       or exists(select 1 from public.invoices ri where ri.store_id=v_store_id and ri.original_invoice_id=v_entity_id and ri.invoice_kind in ('sale_return','purchase_return') and ri.status in ('posted','partially_paid','settled') and ri.deleted_at is null) then
      raise exception 'invoice_cancel_receipt_financial_dependency_exists' using errcode='22023';
    end if;
    select array_agg(distinct sm.product_id order by sm.product_id)
    into v_expected
    from public.stock_movements sm
    where sm.store_id=v_store_id and sm.source_type='invoice'
      and sm.source_id=v_entity_id and sm.deleted_at is null;
    if coalesce(cardinality(v_expected),0)=0 then
      raise exception 'invoice_cancel_receipt_stock_movements_missing' using errcode='22023';
    end if;
  end if;

  if jsonb_typeof(p_operation->'affected_product_ids') is distinct from 'array'
     or jsonb_array_length(p_operation->'affected_product_ids')=0
     or jsonb_array_length(p_operation->'affected_product_ids')>100 then
    raise exception 'stock_receipt_affected_products_invalid' using errcode='22023';
  end if;
  v_affected := array[]::uuid[];
  for v_value in select value from jsonb_array_elements(p_operation->'affected_product_ids') loop
    if jsonb_typeof(v_value) is distinct from 'string'
       or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'stock_receipt_affected_product_id_invalid' using errcode='22023';
    end if;
    v_product := (v_value #>> '{}')::uuid;
    if v_product=any(v_affected) then
      raise exception 'stock_receipt_affected_product_duplicate' using errcode='22023';
    end if;
    v_affected := array_append(v_affected,v_product);
  end loop;
  if v_affected is distinct from v_expected then
    raise exception 'stock_receipt_affected_products_do_not_match_operation' using errcode='22023';
  end if;

  if not exists(
    select 1 from public.products p
    where p.store_id=v_store_id and p.deleted_at is null
      and p.id=any(v_affected)
    having count(*)=cardinality(v_affected)
  ) then
    raise exception 'stock_receipt_product_not_found' using errcode='22023';
  end if;

  -- Validate the complete version-1 per-product basis and its exact product set.
  if jsonb_typeof(v_basis) is distinct from 'object'
     or v_basis - array['version','products']::text[] <> '{}'::jsonb
     or not (v_basis ?& array['version','products'])
     or jsonb_typeof(v_basis->'version') is distinct from 'number'
     or v_basis->>'version' is distinct from '1'
     or jsonb_typeof(v_basis->'products') is distinct from 'array'
     or jsonb_array_length(v_basis->'products')<>cardinality(v_affected) then
    raise exception 'stock_receipt_basis_invalid' using errcode='22023';
  end if;

  v_basis_products := array[]::uuid[];
  for v_item in select value from jsonb_array_elements(v_basis->'products') loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or v_item - array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids']::text[] <> '{}'::jsonb
       or not (v_item ?& array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids'])
       or jsonb_typeof(v_item->'product_id') is distinct from 'string'
       or coalesce(v_item->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_item->'base_stock_revision') is distinct from 'number'
       or coalesce(v_item->>'base_stock_revision','') !~ '^(0|[1-9][0-9]*)$'
       or (v_item->>'base_stock_revision')::numeric>9007199254740991
       or jsonb_typeof(v_item->'predecessor_invoice_ids') is distinct from 'array'
       or jsonb_typeof(v_item->'predecessor_stock_command_ids') is distinct from 'array' then
      raise exception 'stock_receipt_basis_product_invalid' using errcode='22023';
    end if;
    v_product := (v_item->>'product_id')::uuid;
    if v_product=any(v_basis_products) then
      raise exception 'stock_receipt_basis_product_duplicate' using errcode='22023';
    end if;
    v_basis_products := array_append(v_basis_products,v_product);

    v_seen := array[]::uuid[];
    for v_value in select value from jsonb_array_elements(v_item->'predecessor_invoice_ids') loop
      if jsonb_typeof(v_value) is distinct from 'string'
         or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'stock_receipt_invoice_predecessor_invalid' using errcode='22023';
      end if;
      v_product := (v_value #>> '{}')::uuid;
      if v_product=any(v_seen) or (v_kind='invoice_post' and v_product=v_entity_id) then
        raise exception 'stock_receipt_invoice_predecessor_duplicate_or_self' using errcode='22023';
      end if;
      v_seen := array_append(v_seen,v_product);
    end loop;
    v_seen := array[]::uuid[];
    for v_value in select value from jsonb_array_elements(v_item->'predecessor_stock_command_ids') loop
      if jsonb_typeof(v_value) is distinct from 'string'
         or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'stock_receipt_stock_predecessor_invalid' using errcode='22023';
      end if;
      v_product := (v_value #>> '{}')::uuid;
      if v_product=any(v_seen) or v_product=v_command_id then
        raise exception 'stock_receipt_stock_predecessor_duplicate_or_self' using errcode='22023';
      end if;
      v_seen := array_append(v_seen,v_product);
    end loop;
  end loop;
  if v_basis_products is distinct from v_affected then
    raise exception 'stock_receipt_basis_products_do_not_match_operation' using errcode='22023';
  end if;

  v_canonical := jsonb_build_object(
    'store_id',v_store_id,'device_id',v_device_id,'actor_user_id',v_actor,
    'device_sequence',v_sequence,'command_id',v_command_id,
    'operation_kind',v_kind,'entity_id',v_entity_id,
    'payload',v_payload,'affected_product_ids',to_jsonb(v_affected),
    'stock_basis',v_basis
  );
  v_hash := encode(public.digest(convert_to(v_canonical::text,'UTF8'),'sha256'),'hex');

  select * into v_existing
  from public.stock_operation_receipts r
  where r.store_id=v_store_id and r.command_id=v_command_id;
  if found then
    if v_existing.device_id<>v_device_id
       or v_existing.actor_user_id<>v_actor
       or v_existing.device_sequence<>v_sequence
       or v_existing.operation_kind<>v_kind
       or v_existing.entity_id<>v_entity_id
       or v_existing.payload<>v_payload
       or v_existing.payload_hash<>v_hash
       or v_existing.affected_product_ids<>v_affected
       or v_existing.stock_basis<>v_basis then
      raise exception 'stock_receipt_idempotency_payload_mismatch' using errcode='22023';
    end if;
    return jsonb_build_object('receipt_id',v_existing.id,'status',v_existing.status,'duplicate',true,'payload_hash',v_existing.payload_hash);
  end if;

  insert into public.stock_operation_receipts(
    store_id,device_id,actor_user_id,device_sequence,command_id,
    operation_kind,entity_id,payload,payload_hash,affected_product_ids,stock_basis
  ) values (
    v_store_id,v_device_id,v_actor,v_sequence,v_command_id,
    v_kind,v_entity_id,v_payload,v_hash,v_affected,v_basis
  ) on conflict do nothing returning id into v_receipt_id;

  if v_receipt_id is null then
    select * into v_existing
    from public.stock_operation_receipts r
    where r.store_id=v_store_id and r.command_id=v_command_id;
    if found then
      if v_existing.device_id<>v_device_id
         or v_existing.actor_user_id<>v_actor
         or v_existing.device_sequence<>v_sequence
         or v_existing.operation_kind<>v_kind
         or v_existing.entity_id<>v_entity_id
         or v_existing.payload<>v_payload
         or v_existing.payload_hash<>v_hash
         or v_existing.affected_product_ids<>v_affected
         or v_existing.stock_basis<>v_basis then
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

       or (v_payload->>'store_id')::uuid is distinct from v_store_id then
      raise exception 'manual_stock_payload_invalid' using errcode='22023';
    end if;
    v_action := v_payload->>'action';
    if v_action not in ('opening','adjustment_in','adjustment_out') then
      raise exception 'manual_stock_action_invalid' using errcode='22023';
    end if;
    if coalesce(v_payload->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_payload->'quantity') is distinct from 'number'
       or coalesce(v_payload->>'quantity','') !~ '^[0-9]+([.][0-9]{1,3})?$' then
      raise exception 'manual_stock_quantity_or_product_invalid' using errcode='22023';
    end if;
    v_product := (v_payload->>'product_id')::uuid;
    v_quantity := (v_payload->>'quantity')::numeric;
    if v_quantity<=0 or v_quantity>999999999999 then
      raise exception 'manual_stock_quantity_out_of_range' using errcode='22023';
    end if;
    if v_action in ('opening','adjustment_in') then
      if jsonb_typeof(v_payload->'unit_cost_toman') is distinct from 'number'
         or coalesce(v_payload->>'unit_cost_toman','') !~ '^(0|[1-9][0-9]*)$'
         or (v_payload->>'unit_cost_toman')::numeric > 9007199254740991 then
        raise exception 'manual_stock_unit_cost_invalid' using errcode='22023';
      end if;
    elsif v_payload ? 'unit_cost_toman' then
      raise exception 'manual_stock_adjustment_out_cost_must_be_server_calculated' using errcode='22023';
    end if;
    if v_payload ? 'notes' and (
      jsonb_typeof(v_payload->'notes') is distinct from 'string'
      or length(v_payload->>'notes')>1000
      or (v_action='adjustment_out' and length(btrim(v_payload->>'notes'))=0)
    ) then
      raise exception 'manual_stock_notes_invalid' using errcode='22023';
    end if;
    v_expected := array[v_product];
  elsif v_kind='invoice_post' then
    if v_payload - array['invoice_id']::text[] <> '{}'::jsonb
       or not (v_payload ? 'invoice_id')
       or coalesce(v_payload->>'invoice_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (v_payload->>'invoice_id')::uuid is distinct from v_entity_id then
      raise exception 'invoice_post_receipt_payload_invalid' using errcode='22023';
    end if;
    select i.status into v_invoice_status
    from public.invoices i
    where i.id=v_entity_id and i.store_id=v_store_id and i.deleted_at is null;
    if v_invoice_status is distinct from 'draft' then
      raise exception 'invoice_post_receipt_requires_draft' using errcode='22023';
    end if;
    select array_agg(distinct ii.product_id order by ii.product_id)
    into v_expected
    from public.invoice_items ii
    where ii.store_id=v_store_id and ii.invoice_id=v_entity_id and ii.deleted_at is null
      and ii.product_id is not null;
    if coalesce(cardinality(v_expected),0)=0
       or exists(select 1 from public.invoice_items ii where ii.store_id=v_store_id and ii.invoice_id=v_entity_id and ii.deleted_at is null and ii.product_id is null) then
      raise exception 'invoice_post_receipt_products_invalid' using errcode='22023';
    end if;
  else
    if v_payload - array['invoice_id','reason']::text[] <> '{}'::jsonb
       or not (v_payload ?& array['invoice_id','reason'])
       or coalesce(v_payload->>'invoice_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (v_payload->>'invoice_id')::uuid is distinct from v_entity_id
       or jsonb_typeof(v_payload->'reason') is distinct from 'string'
       or length(btrim(v_payload->>'reason'))=0
       or length(v_payload->>'reason')>1000 then
      raise exception 'invoice_cancel_receipt_payload_invalid' using errcode='22023';
    end if;
    select i.status into v_invoice_status
    from public.invoices i
    where i.id=v_entity_id and i.store_id=v_store_id and i.deleted_at is null;
    if v_invoice_status not in ('posted','partially_paid','settled') then
      raise exception 'invoice_cancel_receipt_requires_posted_invoice' using errcode='22023';
    end if;
    if exists(select 1 from public.payment_allocations pa where pa.store_id=v_store_id and pa.invoice_id=v_entity_id)
       or exists(select 1 from public.invoices ri where ri.store_id=v_store_id and ri.original_invoice_id=v_entity_id and ri.invoice_kind in ('sale_return','purchase_return') and ri.status in ('posted','partially_paid','settled') and ri.deleted_at is null) then
      raise exception 'invoice_cancel_receipt_financial_dependency_exists' using errcode='22023';
    end if;
    select array_agg(distinct sm.product_id order by sm.product_id)
    into v_expected
    from public.stock_movements sm
    where sm.store_id=v_store_id and sm.source_type='invoice'
      and sm.source_id=v_entity_id and sm.deleted_at is null;
    if coalesce(cardinality(v_expected),0)=0 then
      raise exception 'invoice_cancel_receipt_stock_movements_missing' using errcode='22023';
    end if;
  end if;

  if jsonb_typeof(p_operation->'affected_product_ids') is distinct from 'array'
     or jsonb_array_length(p_operation->'affected_product_ids')=0
     or jsonb_array_length(p_operation->'affected_product_ids')>100 then
    raise exception 'stock_receipt_affected_products_invalid' using errcode='22023';
  end if;
  v_affected := array[]::uuid[];
  for v_value in select value from jsonb_array_elements(p_operation->'affected_product_ids') loop
    if jsonb_typeof(v_value) is distinct from 'string'
       or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'stock_receipt_affected_product_id_invalid' using errcode='22023';
    end if;
    v_product := (v_value #>> '{}')::uuid;
    if v_product=any(v_affected) then
      raise exception 'stock_receipt_affected_product_duplicate' using errcode='22023';
    end if;
    v_affected := array_append(v_affected,v_product);
  end loop;
  if v_affected is distinct from v_expected then
    raise exception 'stock_receipt_affected_products_do_not_match_operation' using errcode='22023';
  end if;

  if not exists(
    select 1 from public.products p
    where p.store_id=v_store_id and p.deleted_at is null
      and p.id=any(v_affected)
    having count(*)=cardinality(v_affected)
  ) then
    raise exception 'stock_receipt_product_not_found' using errcode='22023';
  end if;

  -- Validate the complete version-1 per-product basis and its exact product set.
  if jsonb_typeof(v_basis) is distinct from 'object'
     or v_basis - array['version','products']::text[] <> '{}'::jsonb
     or not (v_basis ?& array['version','products'])
     or jsonb_typeof(v_basis->'version') is distinct from 'number'
     or v_basis->>'version' is distinct from '1'
     or jsonb_typeof(v_basis->'products') is distinct from 'array'
     or jsonb_array_length(v_basis->'products')<>cardinality(v_affected) then
    raise exception 'stock_receipt_basis_invalid' using errcode='22023';
  end if;

  v_basis_products := array[]::uuid[];
  for v_item in select value from jsonb_array_elements(v_basis->'products') loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or v_item - array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids']::text[] <> '{}'::jsonb
       or not (v_item ?& array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids'])
       or jsonb_typeof(v_item->'product_id') is distinct from 'string'
       or coalesce(v_item->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_item->'base_stock_revision') is distinct from 'number'
       or coalesce(v_item->>'base_stock_revision','') !~ '^(0|[1-9][0-9]*)$'
       or (v_item->>'base_stock_revision')::numeric>9007199254740991
       or jsonb_typeof(v_item->'predecessor_invoice_ids') is distinct from 'array'
       or jsonb_typeof(v_item->'predecessor_stock_command_ids') is distinct from 'array' then
      raise exception 'stock_receipt_basis_product_invalid' using errcode='22023';
    end if;
    v_product := (v_item->>'product_id')::uuid;
    if v_product=any(v_basis_products) then
      raise exception 'stock_receipt_basis_product_duplicate' using errcode='22023';
    end if;
    v_basis_products := array_append(v_basis_products,v_product);

    v_seen := array[]::uuid[];
    for v_value in select value from jsonb_array_elements(v_item->'predecessor_invoice_ids') loop
      if jsonb_typeof(v_value) is distinct from 'string'
         or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'stock_receipt_invoice_predecessor_invalid' using errcode='22023';
      end if;
      v_product := (v_value #>> '{}')::uuid;
      if v_product=any(v_seen) or (v_kind='invoice_post' and v_product=v_entity_id) then
        raise exception 'stock_receipt_invoice_predecessor_duplicate_or_self' using errcode='22023';
      end if;
      v_seen := array_append(v_seen,v_product);
    end loop;
    v_seen := array[]::uuid[];
    for v_value in select value from jsonb_array_elements(v_item->'predecessor_stock_command_ids') loop
      if jsonb_typeof(v_value) is distinct from 'string'
         or coalesce(v_value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'stock_receipt_stock_predecessor_invalid' using errcode='22023';
      end if;
      v_product := (v_value #>> '{}')::uuid;
      if v_product=any(v_seen) or v_product=v_command_id then
        raise exception 'stock_receipt_stock_predecessor_duplicate_or_self' using errcode='22023';
      end if;
      v_seen := array_append(v_seen,v_product);
    end loop;
  end loop;
  if v_basis_products is distinct from v_affected then
    raise exception 'stock_receipt_basis_products_do_not_match_operation' using errcode='22023';
  end if;

  v_canonical := jsonb_build_object(
    'store_id',v_store_id,'device_id',v_device_id,'actor_user_id',v_actor,
    'device_sequence',v_sequence,'command_id',v_command_id,
    'operation_kind',v_kind,'entity_id',v_entity_id,
    'payload',v_payload,'affected_product_ids',to_jsonb(v_affected),
    'stock_basis',v_basis
  );
  v_hash := encode(public.digest(convert_to(v_canonical::text,'UTF8'),'sha256'),'hex');

  select * into v_existing
  from public.stock_operation_receipts r
  where r.store_id=v_store_id and r.command_id=v_command_id;
  if found then
    if v_existing.device_id<>v_device_id
       or v_existing.actor_user_id<>v_actor
       or v_existing.device_sequence<>v_sequence
       or v_existing.operation_kind<>v_kind
       or v_existing.entity_id<>v_entity_id
       or v_existing.payload<>v_payload
       or v_existing.payload_hash<>v_hash
       or v_existing.affected_product_ids<>v_affected
       or v_existing.stock_basis<>v_basis then
      raise exception 'stock_receipt_idempotency_payload_mismatch' using errcode='22023';
    end if;
    return jsonb_build_object('receipt_id',v_existing.id,'status',v_existing.status,'duplicate',true,'payload_hash',v_existing.payload_hash);
  end if;

  insert into public.stock_operation_receipts(
    store_id,device_id,actor_user_id,device_sequence,command_id,
    operation_kind,entity_id,payload,payload_hash,affected_product_ids,stock_basis
  ) values (
    v_store_id,v_device_id,v_actor,v_sequence,v_command_id,
    v_kind,v_entity_id,v_payload,v_hash,v_affected,v_basis
  ) on conflict do nothing returning id into v_receipt_id;

  if v_receipt_id is null then
    select * into v_existing
    from public.stock_operation_receipts r
    where r.store_id=v_store_id and r.command_id=v_command_id;
    if found then
      if v_existing.device_id<>v_device_id
         or v_existing.actor_user_id<>v_actor
         or v_existing.device_sequence<>v_sequence
         or v_existing.operation_kind<>v_kind
         or v_existing.entity_id<>v_entity_id
         or v_existing.payload<>v_payload
         or v_existing.payload_hash<>v_hash
         or v_existing.affected_product_ids<>v_affected
         or v_existing.stock_basis<>v_basis then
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
