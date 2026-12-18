-- Persist stock ordering metadata at the authenticated sync boundary.
-- This migration intentionally hardens ingestion only. The legacy stock inbox
-- processor remains disabled for authoritative use until receipt processing lands.

alter table public.sync_inbox
  add column device_sequence bigint,
  add column stock_basis jsonb;

alter table public.sync_inbox
  drop constraint if exists sync_inbox_stock_metadata_shape;

alter table public.sync_inbox
  add constraint sync_inbox_stock_metadata_shape check (
    (entity_table = 'stock_commands'
      and device_sequence is null and stock_basis is null)
    or
    (entity_table = 'stock_commands'
      and device_sequence is not null and device_sequence > 0
      and stock_basis is not null
      and jsonb_typeof(stock_basis) = 'object'
      and stock_basis - array['version','products']::text[] = '{}'::jsonb
      and stock_basis ?& array['version','products']
      and stock_basis->>'version' = '1'
      and jsonb_typeof(stock_basis->'products') = 'array'
      and case when jsonb_typeof(stock_basis->'products') = 'array' then jsonb_array_length(stock_basis->'products') > 0 else false end)
    or
    (entity_table <> 'stock_commands'
      and device_sequence is null and stock_basis is null)
  ) not valid;

create unique index sync_inbox_stock_device_sequence_unique
  on public.sync_inbox(store_id, device_id, device_sequence)
  where entity_table = 'stock_commands' and device_sequence is not null;

-- Re-declare the trusted function instead of text-patching pg_get_functiondef.
create or replace function private.receive_sync_batch_core(
  p_store_id uuid,
  p_device_id uuid,
  p_changes jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_change jsonb;
  v_table text;
  v_id uuid;
  v_key uuid;
  v_op text;
  v_base bigint;
  v_current bigint;
  v_server jsonb;
  v_inbox_id uuid;
  v_status text;
  v_received integer := 0;
  v_conflicts integer := 0;
  v_existing uuid;
  v_sequence bigint;
  v_basis jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'authentication_required';
  end if;
  if not private.has_store_role(
    p_store_id, array['owner','admin','manager','cashier']::text[]
  ) then
    raise exception 'not_authorized';
  end if;
  if not exists (
    select 1 from public.devices d
    where d.id = p_device_id
      and d.store_id = p_store_id
      and d.user_id = (select auth.uid())
      and d.deleted_at is null
  ) then
    raise exception 'device_not_owned';
  end if;
  if jsonb_typeof(p_changes) <> 'array'
     or jsonb_array_length(p_changes) > 100 then
    raise exception 'invalid_batch_size';
  end if;

  for v_change in select value from jsonb_array_elements(p_changes) loop
    v_table := v_change->>'entity_table';
    v_op := v_change->>'operation';
    v_id := nullif(v_change->>'entity_id','')::uuid;
    v_key := nullif(v_change->>'idempotency_key','')::uuid;
    v_base := coalesce((v_change->>'base_revision')::bigint,0);
    v_sequence := null;
    v_basis := null;

    if v_table is null
       or v_table not in ('products','suppliers','staff','store_expenses','invoices','invoice_items','payment_commands','independent_payment_commands','stock_commands','staff_transaction_commands','staff_personal_expense_commands') then
      raise exception 'unsupported_sync_entity %', v_table;
    end if;
    if v_table in ('stock_commands','payment_commands','independent_payment_commands','staff_transaction_commands','staff_personal_expense_commands')
       and (v_op <> 'insert' or v_base <> 0) then
      raise exception 'invalid_command_envelope' using errcode = '22023';
    end if;
    if v_op not in ('insert','update','delete')
       or v_id is null or v_key is null or v_base < 0 then
      raise exception 'invalid_sync_change';
    end if;
    if jsonb_typeof(v_change->'payload') <> 'object'
       or (v_change->'payload'->>'id')::uuid is distinct from v_id
       or (v_change->'payload'->>'store_id')::uuid is distinct from p_store_id then
      raise exception 'sync_payload_identity_mismatch';
    end if;

    if v_table = 'stock_commands' then
      if v_id is distinct from v_key then
        raise exception 'invalid_stock_command_identity' using errcode = '22023';
      end if;
      if jsonb_typeof(v_change->'device_sequence') <> 'number'
         or coalesce(v_change->>'device_sequence','') !~ '^[1-9][0-9]*$'
         or (v_change->>'device_sequence')::numeric > 9007199254740991 then
        raise exception 'stock_command_sequence_invalid' using errcode = '22023';
      end if;
      v_sequence := (v_change->>'device_sequence')::bigint;
      v_basis := v_change->'stock_basis';
      if jsonb_typeof(v_basis) <> 'object'
         or v_basis - array['version','products']::text[] <> '{}'::jsonb
         or not (v_basis ?& array['version','products'])
         or v_basis->>'version' <> '1'
         or jsonb_typeof(v_basis->'products') <> 'array'
         or case when jsonb_typeof(v_basis->'products') = 'array' then jsonb_array_length(v_basis->'products') <> 1 else true end
         or coalesce(v_change->'payload'->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}
    else
      if v_change ? 'device_sequence' or v_change ? 'stock_basis' then
        raise exception 'unexpected_stock_metadata' using errcode = '22023';
      end if;
    end if;

    select id into v_existing
    from public.sync_inbox
    where store_id = p_store_id
      and device_id = p_device_id
      and idempotency_key = v_key;

    if v_existing is not null then
      if not exists (
        select 1
        from public.sync_inbox si
        where si.id = v_existing
          and si.entity_table = v_table
          and si.entity_id = v_id
          and si.operation = v_op
          and si.base_revision = v_base
          and si.payload = v_change->'payload'
          and si.device_sequence is not distinct from v_sequence
          and si.stock_basis is not distinct from v_basis
      ) then
        raise exception 'idempotency_payload_mismatch' using errcode = '22023';
      end if;
      v_received := v_received + 1;
      continue;
    end if;

    v_current := null;
    v_server := null;
    if v_table in ('stock_commands','payment_commands','independent_payment_commands','staff_transaction_commands','staff_personal_expense_commands') then
      v_status := 'queued';
    elsif v_op in ('update','delete') then
      execute format(
        'select revision,to_jsonb(t) from public.%I t where id=$1 and store_id=$2 and deleted_at is null',
        v_table
      ) into v_current, v_server using v_id, p_store_id;
      if v_current is null or v_current <> v_base then
        v_status := 'conflict';
      else
        v_status := 'queued';
      end if;
    else
      execute format(
        'select to_jsonb(t) from public.%I t where id=$1 and store_id=$2',
        v_table
      ) into v_server using v_id, p_store_id;
      v_status := case when v_server is null then 'queued' else 'conflict' end;
    end if;

    insert into public.sync_inbox(
      store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,
      operation,base_revision,payload,status,device_sequence,stock_basis
    ) values (
      p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,
      v_op,v_base,v_change->'payload',v_status,v_sequence,v_basis
    ) returning id into v_inbox_id;

    if v_status = 'conflict' then
      insert into public.sync_conflicts(
        store_id,inbox_id,entity_table,entity_id,base_revision,
        server_revision,client_payload,server_payload
      ) values (
        p_store_id,v_inbox_id,v_table,v_id,v_base,v_current,
        v_change->'payload',v_server
      );
      v_conflicts := v_conflicts + 1;
    end if;
    v_received := v_received + 1;
  end loop;

  return jsonb_build_object('received',v_received,'conflicts',v_conflicts);
end;
$function$;

         or coalesce(v_change->'payload'->>'action','') not in ('opening','adjustment_in','adjustment_out')
         or exists (
           select 1
           from jsonb_array_elements(case when jsonb_typeof(v_basis->'products') = 'array' then v_basis->'products' else '[]'::jsonb end) as p(value)
           where jsonb_typeof(p.value) <> 'object'
              or p.value - array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids']::text[] <> '{}'::jsonb
              or not (p.value ?& array['product_id','base_stock_revision','predecessor_invoice_ids','predecessor_stock_command_ids'])
              or jsonb_typeof(p.value->'product_id') <> 'string'
              or coalesce(p.value->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}
    else
      if v_change ? 'device_sequence' or v_change ? 'stock_basis' then
        raise exception 'unexpected_stock_metadata' using errcode = '22023';
      end if;
    end if;

    select id into v_existing
    from public.sync_inbox
    where store_id = p_store_id
      and device_id = p_device_id
      and idempotency_key = v_key;

    if v_existing is not null then
      if not exists (
        select 1
        from public.sync_inbox si
        where si.id = v_existing
          and si.entity_table = v_table
          and si.entity_id = v_id
          and si.operation = v_op
          and si.base_revision = v_base
          and si.payload = v_change->'payload'
          and si.device_sequence is not distinct from v_sequence
          and si.stock_basis is not distinct from v_basis
      ) then
        raise exception 'idempotency_payload_mismatch' using errcode = '22023';
      end if;
      v_received := v_received + 1;
      continue;
    end if;

    v_current := null;
    v_server := null;
    if v_table in ('stock_commands','payment_commands','independent_payment_commands','staff_transaction_commands','staff_personal_expense_commands') then
      v_status := 'queued';
    elsif v_op in ('update','delete') then
      execute format(
        'select revision,to_jsonb(t) from public.%I t where id=$1 and store_id=$2 and deleted_at is null',
        v_table
      ) into v_current, v_server using v_id, p_store_id;
      if v_current is null or v_current <> v_base then
        v_status := 'conflict';
      else
        v_status := 'queued';
      end if;
    else
      execute format(
        'select to_jsonb(t) from public.%I t where id=$1 and store_id=$2',
        v_table
      ) into v_server using v_id, p_store_id;
      v_status := case when v_server is null then 'queued' else 'conflict' end;
    end if;

    insert into public.sync_inbox(
      store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,
      operation,base_revision,payload,status,device_sequence,stock_basis
    ) values (
      p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,
      v_op,v_base,v_change->'payload',v_status,v_sequence,v_basis
    ) returning id into v_inbox_id;

    if v_status = 'conflict' then
      insert into public.sync_conflicts(
        store_id,inbox_id,entity_table,entity_id,base_revision,
        server_revision,client_payload,server_payload
      ) values (
        p_store_id,v_inbox_id,v_table,v_id,v_base,v_current,
        v_change->'payload',v_server
      );
      v_conflicts := v_conflicts + 1;
    end if;
    v_received := v_received + 1;
  end loop;

  return jsonb_build_object('received',v_received,'conflicts',v_conflicts);
end;
$function$;

              or lower(p.value->>'product_id') <> lower(v_change->'payload'->>'product_id')
              or jsonb_typeof(p.value->'base_stock_revision') <> 'number'
              or coalesce(p.value->>'base_stock_revision','') !~ '^(0|[1-9][0-9]*)
    else
      if v_change ? 'device_sequence' or v_change ? 'stock_basis' then
        raise exception 'unexpected_stock_metadata' using errcode = '22023';
      end if;
    end if;

    select id into v_existing
    from public.sync_inbox
    where store_id = p_store_id
      and device_id = p_device_id
      and idempotency_key = v_key;

    if v_existing is not null then
      if not exists (
        select 1
        from public.sync_inbox si
        where si.id = v_existing
          and si.entity_table = v_table
          and si.entity_id = v_id
          and si.operation = v_op
          and si.base_revision = v_base
          and si.payload = v_change->'payload'
          and si.device_sequence is not distinct from v_sequence
          and si.stock_basis is not distinct from v_basis
      ) then
        raise exception 'idempotency_payload_mismatch' using errcode = '22023';
      end if;
      v_received := v_received + 1;
      continue;
    end if;

    v_current := null;
    v_server := null;
    if v_table in ('stock_commands','payment_commands','independent_payment_commands','staff_transaction_commands','staff_personal_expense_commands') then
      v_status := 'queued';
    elsif v_op in ('update','delete') then
      execute format(
        'select revision,to_jsonb(t) from public.%I t where id=$1 and store_id=$2 and deleted_at is null',
        v_table
      ) into v_current, v_server using v_id, p_store_id;
      if v_current is null or v_current <> v_base then
        v_status := 'conflict';
      else
        v_status := 'queued';
      end if;
    else
      execute format(
        'select to_jsonb(t) from public.%I t where id=$1 and store_id=$2',
        v_table
      ) into v_server using v_id, p_store_id;
      v_status := case when v_server is null then 'queued' else 'conflict' end;
    end if;

    insert into public.sync_inbox(
      store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,
      operation,base_revision,payload,status,device_sequence,stock_basis
    ) values (
      p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,
      v_op,v_base,v_change->'payload',v_status,v_sequence,v_basis
    ) returning id into v_inbox_id;

    if v_status = 'conflict' then
      insert into public.sync_conflicts(
        store_id,inbox_id,entity_table,entity_id,base_revision,
        server_revision,client_payload,server_payload
      ) values (
        p_store_id,v_inbox_id,v_table,v_id,v_base,v_current,
        v_change->'payload',v_server
      );
      v_conflicts := v_conflicts + 1;
    end if;
    v_received := v_received + 1;
  end loop;

  return jsonb_build_object('received',v_received,'conflicts',v_conflicts);
end;
$function$;

              or (p.value->>'base_stock_revision')::numeric > 9007199254740991
              or jsonb_typeof(p.value->'predecessor_invoice_ids') <> 'array'
              or jsonb_typeof(p.value->'predecessor_stock_command_ids') <> 'array'
              or exists (
                select 1 from jsonb_array_elements(case when jsonb_typeof(p.value->'predecessor_invoice_ids') = 'array' then p.value->'predecessor_invoice_ids' else '[]'::jsonb end) as predecessor(value)
                where jsonb_typeof(predecessor.value) <> 'string'
                   or coalesce(predecessor.value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}
    else
      if v_change ? 'device_sequence' or v_change ? 'stock_basis' then
        raise exception 'unexpected_stock_metadata' using errcode = '22023';
      end if;
    end if;

    select id into v_existing
    from public.sync_inbox
    where store_id = p_store_id
      and device_id = p_device_id
      and idempotency_key = v_key;

    if v_existing is not null then
      if not exists (
        select 1
        from public.sync_inbox si
        where si.id = v_existing
          and si.entity_table = v_table
          and si.entity_id = v_id
          and si.operation = v_op
          and si.base_revision = v_base
          and si.payload = v_change->'payload'
          and si.device_sequence is not distinct from v_sequence
          and si.stock_basis is not distinct from v_basis
      ) then
        raise exception 'idempotency_payload_mismatch' using errcode = '22023';
      end if;
      v_received := v_received + 1;
      continue;
    end if;

    v_current := null;
    v_server := null;
    if v_table in ('stock_commands','payment_commands','independent_payment_commands','staff_transaction_commands','staff_personal_expense_commands') then
      v_status := 'queued';
    elsif v_op in ('update','delete') then
      execute format(
        'select revision,to_jsonb(t) from public.%I t where id=$1 and store_id=$2 and deleted_at is null',
        v_table
      ) into v_current, v_server using v_id, p_store_id;
      if v_current is null or v_current <> v_base then
        v_status := 'conflict';
      else
        v_status := 'queued';
      end if;
    else
      execute format(
        'select to_jsonb(t) from public.%I t where id=$1 and store_id=$2',
        v_table
      ) into v_server using v_id, p_store_id;
      v_status := case when v_server is null then 'queued' else 'conflict' end;
    end if;

    insert into public.sync_inbox(
      store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,
      operation,base_revision,payload,status,device_sequence,stock_basis
    ) values (
      p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,
      v_op,v_base,v_change->'payload',v_status,v_sequence,v_basis
    ) returning id into v_inbox_id;

    if v_status = 'conflict' then
      insert into public.sync_conflicts(
        store_id,inbox_id,entity_table,entity_id,base_revision,
        server_revision,client_payload,server_payload
      ) values (
        p_store_id,v_inbox_id,v_table,v_id,v_base,v_current,
        v_change->'payload',v_server
      );
      v_conflicts := v_conflicts + 1;
    end if;
    v_received := v_received + 1;
  end loop;

  return jsonb_build_object('received',v_received,'conflicts',v_conflicts);
end;
$function$;

              )
              or exists (
                select 1 from jsonb_array_elements(case when jsonb_typeof(p.value->'predecessor_stock_command_ids') = 'array' then p.value->'predecessor_stock_command_ids' else '[]'::jsonb end) as predecessor(value)
                where jsonb_typeof(predecessor.value) <> 'string'
                   or coalesce(predecessor.value #>> '{}','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}
    else
      if v_change ? 'device_sequence' or v_change ? 'stock_basis' then
        raise exception 'unexpected_stock_metadata' using errcode = '22023';
      end if;
    end if;

    select id into v_existing
    from public.sync_inbox
    where store_id = p_store_id
      and device_id = p_device_id
      and idempotency_key = v_key;

    if v_existing is not null then
      if not exists (
        select 1
        from public.sync_inbox si
        where si.id = v_existing
          and si.entity_table = v_table
          and si.entity_id = v_id
          and si.operation = v_op
          and si.base_revision = v_base
          and si.payload = v_change->'payload'
          and si.device_sequence is not distinct from v_sequence
          and si.stock_basis is not distinct from v_basis
      ) then
        raise exception 'idempotency_payload_mismatch' using errcode = '22023';
      end if;
      v_received := v_received + 1;
      continue;
    end if;

    v_current := null;
    v_server := null;
    if v_table in ('stock_commands','payment_commands','independent_payment_commands','staff_transaction_commands','staff_personal_expense_commands') then
      v_status := 'queued';
    elsif v_op in ('update','delete') then
      execute format(
        'select revision,to_jsonb(t) from public.%I t where id=$1 and store_id=$2 and deleted_at is null',
        v_table
      ) into v_current, v_server using v_id, p_store_id;
      if v_current is null or v_current <> v_base then
        v_status := 'conflict';
      else
        v_status := 'queued';
      end if;
    else
      execute format(
        'select to_jsonb(t) from public.%I t where id=$1 and store_id=$2',
        v_table
      ) into v_server using v_id, p_store_id;
      v_status := case when v_server is null then 'queued' else 'conflict' end;
    end if;

    insert into public.sync_inbox(
      store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,
      operation,base_revision,payload,status,device_sequence,stock_basis
    ) values (
      p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,
      v_op,v_base,v_change->'payload',v_status,v_sequence,v_basis
    ) returning id into v_inbox_id;

    if v_status = 'conflict' then
      insert into public.sync_conflicts(
        store_id,inbox_id,entity_table,entity_id,base_revision,
        server_revision,client_payload,server_payload
      ) values (
        p_store_id,v_inbox_id,v_table,v_id,v_base,v_current,
        v_change->'payload',v_server
      );
      v_conflicts := v_conflicts + 1;
    end if;
    v_received := v_received + 1;
  end loop;

  return jsonb_build_object('received',v_received,'conflicts',v_conflicts);
end;
$function$;

              )
              or (select count(*) from jsonb_array_elements(p.value->'predecessor_invoice_ids')) <>
                 (select count(distinct lower(value #>> '{}')) from jsonb_array_elements(p.value->'predecessor_invoice_ids'))
              or (select count(*) from jsonb_array_elements(p.value->'predecessor_stock_command_ids')) <>
                 (select count(distinct lower(value #>> '{}')) from jsonb_array_elements(p.value->'predecessor_stock_command_ids'))
         )
         or (select count(*) from jsonb_array_elements(v_basis->'products')) <>
            (select count(distinct lower(value->>'product_id')) from jsonb_array_elements(v_basis->'products')) then
        raise exception 'stock_command_basis_invalid' using errcode = '22023';
      end if;
    else
      if v_change ? 'device_sequence' or v_change ? 'stock_basis' then
        raise exception 'unexpected_stock_metadata' using errcode = '22023';
      end if;
    end if;

    select id into v_existing
    from public.sync_inbox
    where store_id = p_store_id
      and device_id = p_device_id
      and idempotency_key = v_key;

    if v_existing is not null then
      if not exists (
        select 1
        from public.sync_inbox si
        where si.id = v_existing
          and si.entity_table = v_table
          and si.entity_id = v_id
          and si.operation = v_op
          and si.base_revision = v_base
          and si.payload = v_change->'payload'
          and si.device_sequence is not distinct from v_sequence
          and si.stock_basis is not distinct from v_basis
      ) then
        raise exception 'idempotency_payload_mismatch' using errcode = '22023';
      end if;
      v_received := v_received + 1;
      continue;
    end if;

    v_current := null;
    v_server := null;
    if v_table in ('stock_commands','payment_commands','independent_payment_commands','staff_transaction_commands','staff_personal_expense_commands') then
      v_status := 'queued';
    elsif v_op in ('update','delete') then
      execute format(
        'select revision,to_jsonb(t) from public.%I t where id=$1 and store_id=$2 and deleted_at is null',
        v_table
      ) into v_current, v_server using v_id, p_store_id;
      if v_current is null or v_current <> v_base then
        v_status := 'conflict';
      else
        v_status := 'queued';
      end if;
    else
      execute format(
        'select to_jsonb(t) from public.%I t where id=$1 and store_id=$2',
        v_table
      ) into v_server using v_id, p_store_id;
      v_status := case when v_server is null then 'queued' else 'conflict' end;
    end if;

    insert into public.sync_inbox(
      store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,
      operation,base_revision,payload,status,device_sequence,stock_basis
    ) values (
      p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,
      v_op,v_base,v_change->'payload',v_status,v_sequence,v_basis
    ) returning id into v_inbox_id;

    if v_status = 'conflict' then
      insert into public.sync_conflicts(
        store_id,inbox_id,entity_table,entity_id,base_revision,
        server_revision,client_payload,server_payload
      ) values (
        p_store_id,v_inbox_id,v_table,v_id,v_base,v_current,
        v_change->'payload',v_server
      );
      v_conflicts := v_conflicts + 1;
    end if;
    v_received := v_received + 1;
  end loop;

  return jsonb_build_object('received',v_received,'conflicts',v_conflicts);
end;
$function$;
