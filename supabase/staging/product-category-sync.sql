-- Staging-only support for shared product categories.
-- Adds revision metadata so categories use the same offline inbox and pull cursor as products.
-- No existing product, invoice, or store records are rewritten by this script.

alter table public.product_categories
  add column if not exists revision bigint not null default 1,
  add column if not exists device_id uuid,
  add column if not exists idempotency_key uuid;

alter table public.product_categories
  drop constraint if exists product_categories_store_id_name_key;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.product_categories'::regclass
      and conname='product_categories_revision_positive'
  ) then
    alter table public.product_categories
      add constraint product_categories_revision_positive check (revision > 0);
  end if;
end $$;

create unique index if not exists product_categories_store_active_name_uidx
  on public.product_categories(store_id, lower(name))
  where deleted_at is null;

CREATE OR REPLACE FUNCTION private.receive_sync_batch_core(p_store_id uuid, p_device_id uuid, p_changes jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_change jsonb; v_table text; v_id uuid; v_key uuid; v_op text;
  v_base bigint; v_current bigint; v_server jsonb; v_inbox_id uuid;
  v_status text; v_received integer := 0; v_conflicts integer := 0; v_existing uuid;
begin
  if (select auth.uid()) is null then raise exception 'authentication_required'; end if;
  if not private.has_store_role(p_store_id,array['owner','admin','manager','cashier']::text[]) then raise exception 'not_authorized'; end if;
  if not exists(select 1 from public.devices d where d.id=p_device_id and d.store_id=p_store_id and d.user_id=(select auth.uid()) and d.deleted_at is null) then raise exception 'device_not_owned'; end if;
  if jsonb_typeof(p_changes)<>'array' or jsonb_array_length(p_changes)>100 then raise exception 'invalid_batch_size'; end if;
  for v_change in select value from jsonb_array_elements(p_changes) loop
    v_table:=v_change->>'entity_table'; v_op:=v_change->>'operation';
    v_id:=nullif(v_change->>'entity_id','')::uuid;
    v_key:=nullif(v_change->>'idempotency_key','')::uuid;
    v_base:=coalesce((v_change->>'base_revision')::bigint,0);
    if v_table is null or v_table not in ('product_categories','products','suppliers','staff','store_expenses','invoices','invoice_items','payment_commands','independent_payment_commands','stock_commands','staff_transaction_commands','staff_personal_expense_commands') then
      raise exception 'unsupported_sync_entity %',v_table;
    end if;
    if v_table in ('stock_commands','payment_commands','independent_payment_commands','staff_transaction_commands','staff_personal_expense_commands') and (v_op<>'insert' or v_base<>0) then
      raise exception 'invalid_command_envelope';
    end if;
    if v_op not in ('insert','update','delete') or v_id is null or v_key is null or v_base<0 then raise exception 'invalid_sync_change'; end if;
    if jsonb_typeof(v_change->'payload')<>'object' or (v_change->'payload'->>'id')::uuid is distinct from v_id or (v_change->'payload'->>'store_id')::uuid is distinct from p_store_id then
      raise exception 'sync_payload_identity_mismatch';
    end if;
    select id into v_existing from public.sync_inbox where store_id=p_store_id and device_id=p_device_id and idempotency_key=v_key;
    if v_existing is not null then
      if not exists(select 1 from public.sync_inbox si where si.id=v_existing and si.entity_table=v_table and si.entity_id=v_id and si.operation=v_op and si.base_revision=v_base and si.payload=v_change->'payload') then
        raise exception 'idempotency_payload_mismatch';
      end if;
      v_received:=v_received+1; continue;
    end if;
    v_current:=null; v_server:=null;
    if v_table in ('stock_commands','payment_commands','independent_payment_commands','staff_transaction_commands','staff_personal_expense_commands') then
      v_status:='queued';
    elsif v_op in ('update','delete') then
      execute format('select revision,to_jsonb(t) from public.%I t where id=$1 and store_id=$2 and deleted_at is null',v_table) into v_current,v_server using v_id,p_store_id;
      if v_current is null or v_current<>v_base then v_status:='conflict'; else v_status:='queued'; end if;
    else
      execute format('select to_jsonb(t) from public.%I t where id=$1 and store_id=$2',v_table) into v_server using v_id,p_store_id;
      v_status:=case when v_server is null then 'queued' else 'conflict' end;
    end if;
    insert into public.sync_inbox(store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,operation,base_revision,payload,status)
    values(p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,v_op,v_base,v_change->'payload',v_status)
    returning id into v_inbox_id;
    if v_status='conflict' then
      insert into public.sync_conflicts(store_id,inbox_id,entity_table,entity_id,base_revision,server_revision,client_payload,server_payload)
      values(p_store_id,v_inbox_id,v_table,v_id,v_base,v_current,v_change->'payload',v_server);
      v_conflicts:=v_conflicts+1;
    end if;
    v_received:=v_received+1;
  end loop;
  return jsonb_build_object('received',v_received,'conflicts',v_conflicts);
end;
$function$
;
CREATE OR REPLACE FUNCTION private.process_sync_inbox_core(p_inbox_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_inbox public.sync_inbox%rowtype;
  v_actor uuid := auth.uid();
  v_current_revision bigint;
  v_server_payload jsonb;
  v_conflict_id uuid;
  p public.products%rowtype;
  c public.product_categories%rowtype;
  s public.suppliers%rowtype;
  w public.staff%rowtype;
  e public.store_expenses%rowtype;
  v_stock_result jsonb;
  v_stock_status text;
  v_invoice_result jsonb;
  v_payment_result jsonb;
  v_independent_payment_result jsonb;
begin
  if v_actor is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  select * into v_inbox
  from public.sync_inbox
  where id = p_inbox_id
  for update;

  if not found then
    raise exception 'sync inbox item not found' using errcode = 'P0002';
  end if;
  if not private.has_store_role(v_inbox.store_id, array['owner','admin','manager']::text[]) then
    raise exception 'manager role required to apply synced data' using errcode = '42501';
  end if;
  if v_inbox.status <> 'queued' then
    raise exception 'only queued sync items can be processed' using errcode = '55000';
  end if;
  if v_inbox.entity_table in ('invoices','invoice_items') then
    v_invoice_result:=private.apply_invoice_draft_sync_core(v_inbox.id);
    return v_invoice_result;
  elsif v_inbox.entity_table='payment_commands' then
    v_payment_result:=private.apply_offline_invoice_payment_core(v_inbox.id);
    return v_payment_result;
  elsif v_inbox.entity_table='independent_payment_commands' then
    v_independent_payment_result:=private.apply_independent_payment_command_core(v_inbox.id);
    return v_independent_payment_result;
  end if;
  if v_inbox.entity_table='staff_transaction_commands' then
    return private.apply_staff_transaction_command_core(v_inbox.id);
  end if;
  if v_inbox.entity_table='staff_personal_expense_commands' then
    return private.apply_staff_personal_expense_command_core(v_inbox.id);
  end if;
  if v_inbox.entity_table not in ('product_categories','products','suppliers','staff','stock_commands','store_expenses') then
    raise exception 'entity type is not enabled for safe apply' using errcode = '22023';
  end if;
  if jsonb_typeof(v_inbox.payload) <> 'object'
     or (v_inbox.payload->>'id')::uuid is distinct from v_inbox.entity_id
     or (v_inbox.payload->>'store_id')::uuid is distinct from v_inbox.store_id then
    raise exception 'payload identity mismatch' using errcode = '22023';
  end if;

  if v_inbox.entity_table = 'stock_commands' then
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
  elsif v_inbox.entity_table = 'product_categories' then
    if v_inbox.payload - array['id','store_id','name','sort_order','deleted_at']::text[] <> '{}'::jsonb
       or not (v_inbox.payload ?& array['id','store_id','name','sort_order','deleted_at']) then
      raise exception 'category payload must contain complete category fields' using errcode='22023';
    end if;
    select * into c from jsonb_populate_record(null::public.product_categories,v_inbox.payload);
    if c.name is null or btrim(c.name)='' or length(btrim(c.name))>120
       or c.sort_order is null or c.sort_order<0 then
      raise exception 'invalid product category fields' using errcode='22023';
    end if;
    select revision,to_jsonb(t) into v_current_revision,v_server_payload
    from public.product_categories t
    where id=v_inbox.entity_id and store_id=v_inbox.store_id and deleted_at is null
    for update;
    if v_inbox.operation='insert' then
      if v_current_revision is null then
        insert into public.product_categories(id,store_id,name,sort_order,revision,device_id,idempotency_key,created_at,updated_at)
        values(c.id,c.store_id,btrim(c.name),c.sort_order,1,v_inbox.device_id,v_inbox.idempotency_key,now(),now());
      end if;
    elsif v_inbox.operation='update' then
      if v_current_revision is not null and v_current_revision=v_inbox.base_revision then
        update public.product_categories set name=btrim(c.name),sort_order=c.sort_order,
          revision=revision+1,device_id=v_inbox.device_id,updated_at=now()
        where id=v_inbox.entity_id and store_id=v_inbox.store_id;
      end if;
    else
      if v_current_revision is not null and v_current_revision=v_inbox.base_revision then
        update public.product_categories set deleted_at=now(),revision=revision+1,
          device_id=v_inbox.device_id,updated_at=now()
        where id=v_inbox.entity_id and store_id=v_inbox.store_id;
      end if;
    end if;

  elsif v_inbox.entity_table = 'products' then
    if v_inbox.payload - array['id','store_id','category_id','name','sku','barcode','description','unit_name','purchase_price_toman','sale_price_toman','photo_path','is_active']::text[] <> '{}'::jsonb
       or not (v_inbox.payload ?& array['id','store_id','category_id','name','sku','barcode','description','unit_name','purchase_price_toman','sale_price_toman','photo_path','is_active']) then
      raise exception 'product payload must contain only the complete editable product fields' using errcode = '22023';
    end if;
    select * into p from jsonb_populate_record(null::public.products, v_inbox.payload);
    if p.name is null or btrim(p.name) = '' or p.unit_name is null or btrim(p.unit_name) = ''
       or p.purchase_price_toman < 0 or p.sale_price_toman < 0 then
      raise exception 'invalid product fields' using errcode = '22023';
    end if;
    select revision, to_jsonb(t) into v_current_revision, v_server_payload
    from public.products t where id=v_inbox.entity_id and store_id=v_inbox.store_id and deleted_at is null for update;
    if v_inbox.operation='insert' then
      if v_current_revision is not null then
        v_server_payload := coalesce(v_server_payload,'null'::jsonb);
      else
        insert into public.products(id,store_id,category_id,name,sku,barcode,description,unit_name,purchase_price_toman,sale_price_toman,photo_path,is_active,revision,device_id,idempotency_key,created_at,updated_at)
        values(p.id,p.store_id,p.category_id,p.name,p.sku,p.barcode,p.description,p.unit_name,p.purchase_price_toman,p.sale_price_toman,p.photo_path,p.is_active,1,v_inbox.device_id,v_inbox.idempotency_key,now(),now());
      end if;
    elsif v_inbox.operation='update' then
      if v_current_revision is null or v_current_revision <> v_inbox.base_revision then
        v_server_payload := coalesce(v_server_payload,'null'::jsonb);
      else
        update public.products set category_id=p.category_id,name=p.name,sku=p.sku,barcode=p.barcode,description=p.description,unit_name=p.unit_name,
          purchase_price_toman=p.purchase_price_toman,sale_price_toman=p.sale_price_toman,photo_path=p.photo_path,is_active=p.is_active,
          revision=revision+1,device_id=v_inbox.device_id,updated_at=now()
        where id=v_inbox.entity_id and store_id=v_inbox.store_id;
      end if;
    else
      if v_current_revision is null or v_current_revision <> v_inbox.base_revision then
        v_server_payload := coalesce(v_server_payload,'null'::jsonb);
      else
        update public.products set is_active=false,deleted_at=now(),revision=revision+1,device_id=v_inbox.device_id,updated_at=now()
        where id=v_inbox.entity_id and store_id=v_inbox.store_id;
      end if;
    end if;

  elsif v_inbox.entity_table = 'suppliers' then
    if v_inbox.payload - array['id','store_id','name','phone','address','notes']::text[] <> '{}'::jsonb
       or not (v_inbox.payload ?& array['id','store_id','name','phone','address','notes']) then
      raise exception 'supplier payload must contain only the complete editable supplier fields' using errcode = '22023';
    end if;
    select * into s from jsonb_populate_record(null::public.suppliers, v_inbox.payload);
    if s.name is null or btrim(s.name) = '' then raise exception 'supplier name is required' using errcode='22023'; end if;
    select revision,to_jsonb(t) into v_current_revision,v_server_payload
    from public.suppliers t where id=v_inbox.entity_id and store_id=v_inbox.store_id and deleted_at is null for update;
    if v_inbox.operation='insert' then
      if v_current_revision is null then
        insert into public.suppliers(id,store_id,name,phone,address,notes,revision,device_id,idempotency_key,created_at,updated_at)
        values(s.id,s.store_id,s.name,s.phone,s.address,s.notes,1,v_inbox.device_id,v_inbox.idempotency_key,now(),now());
      end if;
    elsif v_inbox.operation='update' then
      if v_current_revision is not null and v_current_revision=v_inbox.base_revision then
        update public.suppliers set name=s.name,phone=s.phone,address=s.address,notes=s.notes,revision=revision+1,device_id=v_inbox.device_id,updated_at=now()
        where id=v_inbox.entity_id and store_id=v_inbox.store_id;
      end if;
    else
      if v_current_revision is not null and v_current_revision=v_inbox.base_revision then
        update public.suppliers set deleted_at=now(),revision=revision+1,device_id=v_inbox.device_id,updated_at=now()
        where id=v_inbox.entity_id and store_id=v_inbox.store_id;
      end if;
    end if;

  elsif v_inbox.entity_table = 'store_expenses' then
    if v_inbox.payload - array['id','store_id','title','category','amount_toman','incurred_at','notes']::text[] <> '{}'::jsonb
       or not (v_inbox.payload ?& array['id','store_id','title','category','amount_toman','incurred_at','notes']) then
      raise exception 'expense payload must contain only complete expense fields; payment links are created through payment RPC' using errcode='22023';
    end if;
    select * into e from jsonb_populate_record(null::public.store_expenses,v_inbox.payload);
    if e.title is null or btrim(e.title)=''
       or e.amount_toman is null or e.amount_toman<=0
       or e.incurred_at is null then
      raise exception 'invalid expense fields' using errcode='22023';
    end if;
    select revision,to_jsonb(t) into v_current_revision,v_server_payload
    from public.store_expenses t
    where id=v_inbox.entity_id and store_id=v_inbox.store_id and deleted_at is null
    for update;
    if v_inbox.operation='insert' then
      if v_current_revision is null then
        insert into public.store_expenses(id,store_id,title,category,amount_toman,incurred_at,payment_id,notes,
          revision,device_id,idempotency_key,created_at,updated_at)
        values(e.id,e.store_id,e.title,e.category,e.amount_toman,e.incurred_at,null,e.notes,
          1,v_inbox.device_id,v_inbox.idempotency_key,now(),now());
      end if;
    elsif v_inbox.operation='update' then
      if v_current_revision is not null and v_current_revision=v_inbox.base_revision then
        if exists(select 1 from public.store_expenses x where x.id=v_inbox.entity_id and x.payment_id is not null) then
          raise exception 'linked_expense_requires_payment_workflow' using errcode='55000';
        end if;
        update public.store_expenses set title=e.title,category=e.category,amount_toman=e.amount_toman,
          incurred_at=e.incurred_at,notes=e.notes,revision=revision+1,device_id=v_inbox.device_id,updated_at=now()
        where id=v_inbox.entity_id and store_id=v_inbox.store_id;
      end if;
    else
      if v_current_revision is not null and v_current_revision=v_inbox.base_revision then
        if exists(select 1 from public.store_expenses x where x.id=v_inbox.entity_id and x.payment_id is not null) then
          raise exception 'linked_expense_requires_payment_workflow' using errcode='55000';
        end if;
        update public.store_expenses set deleted_at=now(),revision=revision+1,device_id=v_inbox.device_id,updated_at=now()
        where id=v_inbox.entity_id and store_id=v_inbox.store_id;
      end if;
    end if;

  elsif v_inbox.entity_table = 'staff' then
    if v_inbox.payload - array['id','store_id','name','phone','role_title','is_active']::text[] <> '{}'::jsonb
       or not (v_inbox.payload ?& array['id','store_id','name','phone','role_title','is_active']) then
      raise exception 'staff payload must contain only the complete editable staff fields' using errcode = '22023';
    end if;
    select * into w from jsonb_populate_record(null::public.staff, v_inbox.payload);
    if w.name is null or btrim(w.name) = '' then raise exception 'staff name is required' using errcode='22023'; end if;
    select revision,to_jsonb(t) into v_current_revision,v_server_payload
    from public.staff t where id=v_inbox.entity_id and store_id=v_inbox.store_id and deleted_at is null for update;
    if v_inbox.operation='insert' then
      if v_current_revision is null then
        insert into public.staff(id,store_id,name,phone,role_title,is_active,revision,device_id,idempotency_key,created_at,updated_at)
        values(w.id,w.store_id,w.name,w.phone,w.role_title,w.is_active,1,v_inbox.device_id,v_inbox.idempotency_key,now(),now());
      end if;
    elsif v_inbox.operation='update' then
      if v_current_revision is not null and v_current_revision=v_inbox.base_revision then
        update public.staff set name=w.name,phone=w.phone,role_title=w.role_title,is_active=w.is_active,revision=revision+1,device_id=v_inbox.device_id,updated_at=now()
        where id=v_inbox.entity_id and store_id=v_inbox.store_id;
      end if;
    else
      if v_current_revision is not null and v_current_revision=v_inbox.base_revision then
        update public.staff set is_active=false,deleted_at=now(),revision=revision+1,device_id=v_inbox.device_id,updated_at=now()
        where id=v_inbox.entity_id and store_id=v_inbox.store_id;
      end if;
    end if;
  end if;

  if v_inbox.operation='insert' and v_current_revision is not null
     or v_inbox.operation in ('update','delete') and (v_current_revision is null or v_current_revision <> v_inbox.base_revision) then
    insert into public.sync_conflicts(store_id,inbox_id,entity_table,entity_id,base_revision,server_revision,client_payload,server_payload)
    values(v_inbox.store_id,v_inbox.id,v_inbox.entity_table,v_inbox.entity_id,v_inbox.base_revision,v_current_revision,v_inbox.payload,v_server_payload)
    returning id into v_conflict_id;
    update public.sync_inbox set status='conflict',processed_at=now(),result=jsonb_build_object('reason','revision_or_identity_conflict','conflict_id',v_conflict_id)
    where id=v_inbox.id;
    return jsonb_build_object('status','conflict','conflict_id',v_conflict_id);
  end if;

  update public.sync_inbox set status='applied',processed_at=now(),
    result=jsonb_build_object('status','applied','entity_table',v_inbox.entity_table,'entity_id',v_inbox.entity_id)
  where id=v_inbox.id;

  insert into public.audit_logs(store_id,actor_user_id,device_id,action,entity_table,entity_id,before_data,after_data)
  values(v_inbox.store_id,v_actor,v_inbox.device_id,'sync_apply_'||v_inbox.operation,v_inbox.entity_table,v_inbox.entity_id,
    v_server_payload,
    case when v_inbox.operation='delete' then jsonb_build_object('deleted_at',now()) else v_inbox.payload end);

  return jsonb_build_object('status','applied','entity_table',v_inbox.entity_table,'entity_id',v_inbox.entity_id);
end;
$function$
;
CREATE OR REPLACE FUNCTION private.process_sync_inbox_batch_core(p_store_id uuid, p_limit integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid:=auth.uid(); v_item record; v_result jsonb; v_state text; v_message text;
  v_results jsonb:='[]'::jsonb; v_applied integer:=0; v_conflicts integer:=0; v_rejected integer:=0; v_retryable integer:=0;
begin
  if v_actor is null then raise exception 'authentication_required' using errcode='28000'; end if;
  if not private.has_store_role(p_store_id,array['owner','admin','manager']::text[]) then raise exception 'manager_role_required' using errcode='42501'; end if;
  if p_limit is null or p_limit<1 or p_limit>100 then raise exception 'invalid_batch_limit' using errcode='22023'; end if;
  for v_item in
    select id from public.sync_inbox where store_id=p_store_id and status='queued'
    order by case
      when operation<>'delete' and entity_table='product_categories' then 0
      when operation<>'delete' and entity_table in ('products','suppliers','staff','store_expenses') then 1
      when operation='delete' and entity_table='invoice_items' then 2
      when operation='delete' and entity_table='invoices' then 3
      when operation<>'delete' and entity_table='invoices' and payload->>'invoice_kind' in ('sale','purchase') then 4
      when operation<>'delete' and entity_table='invoices' and payload->>'invoice_kind' in ('sale_return','purchase_return') then 5
      when operation<>'delete' and entity_table='invoices' then 5
      when operation<>'delete' and entity_table='invoice_items' then 6
      when entity_table in ('payment_commands','stock_commands','staff_transaction_commands','staff_personal_expense_commands') then 7
      when entity_table='independent_payment_commands' then 8
      when operation='delete' and entity_table='products' then 9
      else 10 end, received_at,id
    limit p_limit for update skip locked
  loop
    begin
      v_result:=private.process_sync_inbox_core(v_item.id);
      if v_result->>'status' in ('applied','recorded','already_recorded') then v_applied:=v_applied+1;
      elsif v_result->>'status'='conflict' then v_conflicts:=v_conflicts+1;
      elsif v_result->>'status'='rejected' then v_rejected:=v_rejected+1; end if;
      v_results:=v_results||jsonb_build_array(jsonb_build_object('inbox_id',v_item.id,'result',v_result));
    exception when others then
      get stacked diagnostics v_state=returned_sqlstate,v_message=message_text;
      if v_state in ('22023','23514','22003','22P02','23502','23503','23505','55000') then
        update public.sync_inbox set status='rejected',processed_at=now(),result=jsonb_build_object('status','rejected','error_code',v_state,'reason',left(v_message,500)) where id=v_item.id;
        v_rejected:=v_rejected+1;
        v_results:=v_results||jsonb_build_array(jsonb_build_object('inbox_id',v_item.id,'status','rejected','error_code',v_state));
      else
        v_retryable:=v_retryable+1;
        v_results:=v_results||jsonb_build_array(jsonb_build_object('inbox_id',v_item.id,'status','retryable','error_code',v_state));
      end if;
    end;
  end loop;
  return jsonb_build_object('store_id',p_store_id,'processed',jsonb_array_length(v_results),'applied',v_applied,'conflicts',v_conflicts,'rejected',v_rejected,'retryable',v_retryable,'results',v_results);
end;
$function$
;
