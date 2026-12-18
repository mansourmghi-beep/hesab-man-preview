
do $migration$
declare
 v_receive text;
 v_process text;
 old_fragment text;
 new_fragment text;
begin
 -- Extend the inbound staging allowlist with a single-command stock operation.
 v_receive:=pg_get_functiondef('private.receive_sync_batch_core(uuid,uuid,jsonb)'::regprocedure);
 old_fragment:=$a$if v_table is null or v_table not in ('products','suppliers','staff','store_expenses','invoices') then raise exception 'unsupported_sync_entity %',v_table; end if;$a$;
 new_fragment:=$b$if v_table is null or v_table not in ('products','suppliers','staff','store_expenses','invoices','stock_commands') then raise exception 'unsupported_sync_entity %',v_table; end if;
    if v_table='stock_commands' and (v_op<>'insert' or v_base<>0 or v_id is distinct from v_key) then raise exception 'invalid_stock_command_identity'; end if;$b$;
 if position(old_fragment in v_receive)=0 then raise exception 'receive allowlist fragment missing'; end if;
 v_receive:=replace(v_receive,old_fragment,new_fragment);

 old_fragment:=$a$if v_op in ('update','delete') then
      execute format('select revision,to_jsonb(t) from public.%I t where id=$1 and store_id=$2 and deleted_at is null',v_table) into v_current,v_server using v_id,p_store_id;
      if v_current is null or v_current<>v_base then v_status:='conflict'; else v_status:='queued'; end if;
    else$a$;
 new_fragment:=$b$if v_table='stock_commands' then
      v_status:='queued';
    elsif v_op in ('update','delete') then
      execute format('select revision,to_jsonb(t) from public.%I t where id=$1 and store_id=$2 and deleted_at is null',v_table) into v_current,v_server using v_id,p_store_id;
      if v_current is null or v_current<>v_base then v_status:='conflict'; else v_status:='queued'; end if;
    else$b$;
 if position(old_fragment in v_receive)=0 then raise exception 'receive revision fragment missing'; end if;
 v_receive:=replace(v_receive,old_fragment,new_fragment);
 execute v_receive;

 -- Extend safe inbox processor with a strict one-command stock payload branch.
 v_process:=pg_get_functiondef('private.process_sync_inbox_core(uuid)'::regprocedure);
 old_fragment:=$a$p public.products%rowtype;
  s public.suppliers%rowtype;
  w public.staff%rowtype;
begin$a$;
 new_fragment:=$b$p public.products%rowtype;
  s public.suppliers%rowtype;
  w public.staff%rowtype;
  v_stock_result jsonb;
  v_stock_status text;
begin$b$;
 if position(old_fragment in v_process)=0 then raise exception 'process declarations fragment missing'; end if;
 v_process:=replace(v_process,old_fragment,new_fragment);

 old_fragment:=$a$if v_inbox.entity_table not in ('products','suppliers','staff') then$a$;
 new_fragment:=$b$if v_inbox.entity_table not in ('products','suppliers','staff','stock_commands') then$b$;
 if position(old_fragment in v_process)=0 then raise exception 'process allowlist fragment missing'; end if;
 v_process:=replace(v_process,old_fragment,new_fragment);

 old_fragment:=$a$if v_inbox.entity_table = 'products' then$a$;
 new_fragment:=$b$if v_inbox.entity_table = 'stock_commands' then
    if v_inbox.operation<>'insert' or v_inbox.base_revision<>0
       or v_inbox.entity_id is distinct from v_inbox.idempotency_key
       or v_inbox.payload - array['id','store_id','action','product_id','quantity','unit_cost_toman','notes']::text[] <> '{}'::jsonb
       or not (v_inbox.payload ?& array['id','store_id','action','product_id','quantity']) then
      raise exception 'invalid_stock_command_payload' using errcode='22023';
    end if;
    if (v_inbox.payload->>'id')::uuid is distinct from v_inbox.idempotency_key
       or (v_inbox.payload->>'store_id')::uuid is distinct from v_inbox.store_id then
      raise exception 'stock_command_identity_mismatch' using errcode='22023';
    end if;
    v_stock_result:=private.apply_offline_stock_batch_core(
      v_inbox.store_id,v_inbox.device_id,
      jsonb_build_array(jsonb_build_object(
        'action',v_inbox.payload->>'action',
        'product_id',v_inbox.payload->>'product_id',
        'quantity',v_inbox.payload->>'quantity',
        'unit_cost_toman',v_inbox.payload->'unit_cost_toman',
        'idempotency_key',v_inbox.idempotency_key,
        'notes',v_inbox.payload->'notes'
      ))
    );
    v_stock_status:=v_stock_result->'results'->0->>'status';
    if v_stock_status in ('recorded','already_recorded') then
      update public.sync_inbox set status='applied',processed_at=now(),
        result=jsonb_build_object('status',v_stock_status,'stock_result',v_stock_result)
      where id=v_inbox.id;
      insert into public.audit_logs(store_id,actor_user_id,device_id,action,entity_table,entity_id,after_data)
      values(v_inbox.store_id,v_actor,v_inbox.device_id,'sync_apply_stock_command','stock_commands',
        v_inbox.entity_id,v_stock_result);
      return jsonb_build_object('status',v_stock_status,'stock_result',v_stock_result);
    else
      update public.sync_inbox set status='rejected',processed_at=now(),
        result=jsonb_build_object('status','rejected','stock_result',v_stock_result)
      where id=v_inbox.id;
      return jsonb_build_object('status','rejected','stock_result',v_stock_result);
    end if;
  elsif v_inbox.entity_table = 'products' then$b$;
 if position(old_fragment in v_process)=0 then raise exception 'process entity branch fragment missing'; end if;
 v_process:=replace(v_process,old_fragment,new_fragment);
 execute v_process;
end;
$migration$;
