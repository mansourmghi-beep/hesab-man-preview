create or replace function private.process_sync_inbox_core(p_inbox_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inbox public.sync_inbox%rowtype;
  v_actor uuid := auth.uid();
  v_current_revision bigint;
  v_server_payload jsonb;
  v_conflict_id uuid;
  p public.products%rowtype;
  s public.suppliers%rowtype;
  w public.staff%rowtype;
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
  if v_inbox.entity_table not in ('products','suppliers','staff') then
    raise exception 'entity type is not enabled for safe apply' using errcode = '22023';
  end if;
  if jsonb_typeof(v_inbox.payload) <> 'object'
     or (v_inbox.payload->>'id')::uuid is distinct from v_inbox.entity_id
     or (v_inbox.payload->>'store_id')::uuid is distinct from v_inbox.store_id then
    raise exception 'payload identity mismatch' using errcode = '22023';
  end if;

  if v_inbox.entity_table = 'products' then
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
$$;

revoke all on function private.process_sync_inbox_core(uuid) from public, anon, authenticated;
grant execute on function private.process_sync_inbox_core(uuid) to authenticated;

create or replace function public.process_sync_inbox(p_inbox_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.process_sync_inbox_core(p_inbox_id);
$$;

revoke all on function public.process_sync_inbox(uuid) from public, anon;
grant execute on function public.process_sync_inbox(uuid) to authenticated;