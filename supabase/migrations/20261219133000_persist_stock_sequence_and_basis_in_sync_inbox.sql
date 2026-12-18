-- Persist the durable per-device stock sequence and observed product checkpoint
-- at the authenticated sync boundary. This is ingestion hardening only: the
-- existing stock processor is not yet receipt-authoritative after this migration.

alter table public.sync_inbox
  add column device_sequence bigint,
  add column stock_basis jsonb;

-- Keep pre-protocol rows updateable for explicit quarantine/reconciliation.
-- New stock commands are still required to carry both fields by the receive RPC.
alter table public.sync_inbox
  add constraint sync_inbox_stock_metadata_shape check (
    (
      entity_table = 'stock_commands'
      and device_sequence is null
      and stock_basis is null
    )
    or
    (
      entity_table = 'stock_commands'
      and device_sequence is not null
      and device_sequence > 0
      and stock_basis is not null
      and jsonb_typeof(stock_basis) = 'object'
    )
    or
    (
      entity_table <> 'stock_commands'
      and device_sequence is null
      and stock_basis is null
    )
  ) not valid;

create unique index sync_inbox_stock_device_sequence_unique
  on public.sync_inbox(store_id, device_id, device_sequence)
  where entity_table = 'stock_commands' and device_sequence is not null;

-- Patch the trusted receive core fail-closed so the transport envelope metadata
-- cannot be silently discarded between the device and the server inbox.
do $migration$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  v_def := pg_get_functiondef('private.receive_sync_batch_core(uuid,uuid,jsonb)'::regprocedure);

  v_old := 'v_existing uuid;';
  v_new := E'v_existing uuid;\n  v_sequence bigint;\n  v_basis jsonb;';
  if position(v_old in v_def)=0 or
     length(v_def)-length(replace(v_def,v_old,'')) <> length(v_old) then
    raise exception 'stock_sync_receive_declaration_marker_missing_or_ambiguous';
  end if;
  v_def := replace(v_def,v_old,v_new);

  -- pg_get_functiondef normalizes whitespace; match the exception and closing
  -- IF with a whitespace-tolerant regular expression instead of a byte marker.
  v_old := $pattern$raise exception 'invalid_stock_command_identity';[[:space:]]*end if;$pattern$;
  v_new := $new$raise exception 'invalid_stock_command_identity'; end if;
    if v_table='stock_commands' then
      if jsonb_typeof(v_change->'device_sequence') <> 'number'
         or coalesce(v_change->>'device_sequence','') !~ '^[1-9][0-9]*

  v_old := $old$and si.entity_id=v_id and si.operation=v_op
          and si.base_revision=v_base and si.payload=v_change->'payload'$old$;
  v_new := $new$and si.entity_id=v_id and si.operation=v_op
          and si.base_revision=v_base and si.payload=v_change->'payload'
          and si.device_sequence is not distinct from v_sequence
          and si.stock_basis is not distinct from v_basis$new$;
  if position(v_old in v_def)=0 or
     length(v_def)-length(replace(v_def,v_old,'')) <> length(v_old) then
    raise exception 'stock_sync_receive_idempotency_marker_missing_or_ambiguous';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := $old$insert into public.sync_inbox(store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,operation,base_revision,payload,status)
    values(p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,v_op,v_base,v_change->'payload',v_status)$old$;
  v_new := $new$insert into public.sync_inbox(
      store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,
      operation,base_revision,payload,status,device_sequence,stock_basis
    )
    values(
      p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,v_op,v_base,
      v_change->'payload',v_status,v_sequence,v_basis
    )$new$;
  if position(v_old in v_def)=0 or
     length(v_def)-length(replace(v_def,v_old,'')) <> length(v_old) then
    raise exception 'stock_sync_receive_insert_marker_missing_or_ambiguous';
  end if;
  v_def := replace(v_def,v_old,v_new);

  execute v_def;
end;
$migration$;

-- Legacy rows with both metadata columns null remain visible for reconciliation.
-- They are not valid new submissions: the receive core above rejects missing metadata.

         or (v_change->>'device_sequence')::numeric > 9007199254740991 then
        raise exception 'stock_command_sequence_invalid' using errcode='22023';
      end if;
      v_sequence := (v_change->>'device_sequence')::bigint;
      v_basis := v_change->'stock_basis';
      if jsonb_typeof(v_basis) <> 'object'
         or v_basis - array['version','product_id','base_stock_revision']::text[] <> '{}'::jsonb
         or not (v_basis ?& array['version','product_id','base_stock_revision'])
         or v_basis->>'version' <> '1'
         or (v_basis->>'product_id')::uuid is distinct from (v_change->'payload'->>'product_id')::uuid
         or coalesce(v_basis->>'base_stock_revision','') !~ '^(0|[1-9][0-9]*)

  v_old := $old$and si.entity_id=v_id and si.operation=v_op
          and si.base_revision=v_base and si.payload=v_change->'payload'$old$;
  v_new := $new$and si.entity_id=v_id and si.operation=v_op
          and si.base_revision=v_base and si.payload=v_change->'payload'
          and si.device_sequence is not distinct from v_sequence
          and si.stock_basis is not distinct from v_basis$new$;
  if position(v_old in v_def)=0 or
     length(v_def)-length(replace(v_def,v_old,'')) <> length(v_old) then
    raise exception 'stock_sync_receive_idempotency_marker_missing_or_ambiguous';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := $old$insert into public.sync_inbox(store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,operation,base_revision,payload,status)
    values(p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,v_op,v_base,v_change->'payload',v_status)$old$;
  v_new := $new$insert into public.sync_inbox(
      store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,
      operation,base_revision,payload,status,device_sequence,stock_basis
    )
    values(
      p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,v_op,v_base,
      v_change->'payload',v_status,v_sequence,v_basis
    )$new$;
  if position(v_old in v_def)=0 or
     length(v_def)-length(replace(v_def,v_old,'')) <> length(v_old) then
    raise exception 'stock_sync_receive_insert_marker_missing_or_ambiguous';
  end if;
  v_def := replace(v_def,v_old,v_new);

  execute v_def;
end;
$migration$;

-- Legacy rows with both metadata columns null remain visible for reconciliation.
-- They are not valid new submissions: the receive core above rejects missing metadata.

         or (v_basis->>'base_stock_revision')::numeric > 9007199254740991
         or v_change->'payload'->>'action' not in ('opening','adjustment_in','adjustment_out') then
        raise exception 'stock_command_basis_invalid' using errcode='22023';
      end if;
    else
      if v_change ? 'device_sequence' or v_change ? 'stock_basis' then
        raise exception 'unexpected_stock_metadata' using errcode='22023';
      end if;
      v_sequence := null;
      v_basis := null;
    end if;$new$;
  if regexp_count(v_def, v_old) <> 1 then
    raise exception 'stock_sync_receive_validation_marker_missing_or_ambiguous';
  end if;
  v_def := regexp_replace(v_def, v_old, v_new);

  v_old := $old$and si.entity_id=v_id and si.operation=v_op
          and si.base_revision=v_base and si.payload=v_change->'payload'$old$;
  v_new := $new$and si.entity_id=v_id and si.operation=v_op
          and si.base_revision=v_base and si.payload=v_change->'payload'
          and si.device_sequence is not distinct from v_sequence
          and si.stock_basis is not distinct from v_basis$new$;
  if position(v_old in v_def)=0 or
     length(v_def)-length(replace(v_def,v_old,'')) <> length(v_old) then
    raise exception 'stock_sync_receive_idempotency_marker_missing_or_ambiguous';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := $old$insert into public.sync_inbox(store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,operation,base_revision,payload,status)
    values(p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,v_op,v_base,v_change->'payload',v_status)$old$;
  v_new := $new$insert into public.sync_inbox(
      store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,
      operation,base_revision,payload,status,device_sequence,stock_basis
    )
    values(
      p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,v_op,v_base,
      v_change->'payload',v_status,v_sequence,v_basis
    )$new$;
  if position(v_old in v_def)=0 or
     length(v_def)-length(replace(v_def,v_old,'')) <> length(v_old) then
    raise exception 'stock_sync_receive_insert_marker_missing_or_ambiguous';
  end if;
  v_def := replace(v_def,v_old,v_new);

  execute v_def;
end;
$migration$;

-- Legacy rows with both metadata columns null remain visible for reconciliation.
-- They are not valid new submissions: the receive core above rejects missing metadata.
