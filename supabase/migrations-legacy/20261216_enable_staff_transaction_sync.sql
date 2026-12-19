-- Enable the dedicated offline staff transaction command in the sync inbox.
-- The command is processed by the existing private append-only payroll core.
create or replace function private.receive_sync_batch_core(
  p_store_id uuid,
  p_device_id uuid,
  p_changes jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to ''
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
begin
  if (select auth.uid()) is null then raise exception 'authentication_required'; end if;
  if not private.has_store_role(p_store_id, array['owner','admin','manager','cashier']::text[]) then
    raise exception 'not_authorized';
  end if;
  if not exists (
    select 1 from public.devices d
    where d.id = p_device_id and d.store_id = p_store_id
      and d.user_id = (select auth.uid()) and d.deleted_at is null
  ) then raise exception 'device_not_owned'; end if;
  if jsonb_typeof(p_changes) <> 'array' or jsonb_array_length(p_changes) > 100 then
    raise exception 'invalid_batch_size';
  end if;

  for v_change in select value from jsonb_array_elements(p_changes) loop
    v_table := v_change->>'entity_table';
    v_op := v_change->>'operation';
    v_id := nullif(v_change->>'entity_id','')::uuid;
    v_key := nullif(v_change->>'idempotency_key','')::uuid;
    v_base := coalesce((v_change->>'base_revision')::bigint,0);

    if v_table is null or v_table not in (
      'products','suppliers','staff','store_expenses','invoices','invoice_items',
      'payment_commands','independent_payment_commands','stock_commands',
      'staff_transaction_commands'
    ) then
      raise exception 'unsupported_sync_entity %', v_table;
    end if;

    if v_table in (
      'stock_commands','payment_commands','independent_payment_commands','staff_transaction_commands'
    ) and (v_op <> 'insert' or v_base <> 0) then
      raise exception 'invalid_command_envelope';
    end if;

    if v_op not in ('insert','update','delete') or v_id is null or v_key is null or v_base < 0 then
      raise exception 'invalid_sync_change';
    end if;

    if jsonb_typeof(v_change->'payload') <> 'object'
      or (v_change->'payload'->>'id')::uuid is distinct from v_id
      or (v_change->'payload'->>'store_id')::uuid is distinct from p_store_id then
      raise exception 'sync_payload_identity_mismatch';
    end if;

    select id into v_existing
    from public.sync_inbox
    where store_id = p_store_id and device_id = p_device_id and idempotency_key = v_key;

    if v_existing is not null then
      if not exists (
        select 1 from public.sync_inbox si
        where si.id = v_existing and si.entity_table = v_table
          and si.entity_id = v_id and si.operation = v_op
          and si.base_revision = v_base and si.payload = v_change->'payload'
      ) then raise exception 'idempotency_payload_mismatch'; end if;
      v_received := v_received + 1;
      continue;
    end if;

    v_current := null;
    v_server := null;
    if v_table in (
      'stock_commands','payment_commands','independent_payment_commands','staff_transaction_commands'
    ) then
      v_status := 'queued';
    elsif v_op in ('update','delete') then
      execute format(
        'select revision,to_jsonb(t) from public.%I t where id=$1 and store_id=$2 and deleted_at is null',
        v_table
      ) into v_current,v_server using v_id,p_store_id;
      if v_current is null or v_current <> v_base then v_status := 'conflict';
      else v_status := 'queued'; end if;
    else
      execute format('select to_jsonb(t) from public.%I t where id=$1 and store_id=$2',v_table)
        into v_server using v_id,p_store_id;
      v_status := case when v_server is null then 'queued' else 'conflict' end;
    end if;

    insert into public.sync_inbox(
      store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,
      operation,base_revision,payload,status
    )
    values(
      p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,
      v_op,v_base,v_change->'payload',v_status
    )
    returning id into v_inbox_id;

    if v_status = 'conflict' then
      insert into public.sync_conflicts(
        store_id,inbox_id,entity_table,entity_id,base_revision,server_revision,client_payload,server_payload
      )
      values(p_store_id,v_inbox_id,v_table,v_id,v_base,v_current,v_change->'payload',v_server);
      v_conflicts := v_conflicts + 1;
    end if;
    v_received := v_received + 1;
  end loop;

  return jsonb_build_object('received',v_received,'conflicts',v_conflicts);
end;
$function$;

create or replace function private.process_sync_inbox_batch_core(
  p_store_id uuid,
  p_limit integer default 25
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_item record;
  v_result jsonb;
  v_state text;
  v_message text;
  v_results jsonb := '[]'::jsonb;
  v_applied integer := 0;
  v_conflicts integer := 0;
  v_rejected integer := 0;
  v_retryable integer := 0;
begin
  if v_actor is null then raise exception 'authentication_required' using errcode = '28000'; end if;
  if not private.has_store_role(p_store_id, array['owner','admin','manager']::text[]) then
    raise exception 'manager_role_required' using errcode = '42501';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'invalid_batch_limit' using errcode = '22023';
  end if;

  for v_item in
    select id
    from public.sync_inbox
    where store_id = p_store_id and status = 'queued'
    order by
      case
        when operation <> 'delete' and entity_table in ('products','suppliers','staff','store_expenses') then 0
        when operation = 'delete' and entity_table = 'invoice_items' then 1
        when operation = 'delete' and entity_table = 'invoices' then 2
        when operation <> 'delete' and entity_table = 'invoices'
          and payload->>'invoice_kind' in ('sale','purchase') then 3
        when operation <> 'delete' and entity_table = 'invoices'
          and payload->>'invoice_kind' in ('sale_return','purchase_return') then 4
        when operation <> 'delete' and entity_table = 'invoices' then 4
        when operation <> 'delete' and entity_table = 'invoice_items' then 5
        when entity_table in ('payment_commands','stock_commands','staff_transaction_commands') then 6
        when entity_table = 'independent_payment_commands' then 7
        when operation = 'delete' and entity_table = 'products' then 8
        else 9
      end,
      received_at,id
    limit p_limit
    for update skip locked
  loop
    begin
      v_result := private.process_sync_inbox_core(v_item.id);
      if v_result->>'status' in ('applied','recorded','already_recorded') then v_applied := v_applied + 1;
      elsif v_result->>'status' = 'conflict' then v_conflicts := v_conflicts + 1;
      elsif v_result->>'status' = 'rejected' then v_rejected := v_rejected + 1;
      end if;
      v_results := v_results || jsonb_build_array(jsonb_build_object('inbox_id',v_item.id,'result',v_result));
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
      if v_state in ('22023','23514','22003','22P02','23502','23503','23505','55000') then
        update public.sync_inbox set status='rejected', processed_at=now(),
          result=jsonb_build_object('status','rejected','error_code',v_state,'reason',left(v_message,500))
        where id=v_item.id;
        v_rejected := v_rejected + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object('inbox_id',v_item.id,'status','rejected','error_code',v_state));
      else
        v_retryable := v_retryable + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object('inbox_id',v_item.id,'status','retryable','error_code',v_state));
      end if;
    end;
  end loop;

  return jsonb_build_object('store_id',p_store_id,'processed',jsonb_array_length(v_results),
    'applied',v_applied,'conflicts',v_conflicts,'rejected',v_rejected,'retryable',v_retryable,'results',v_results);
end;
$function$;
