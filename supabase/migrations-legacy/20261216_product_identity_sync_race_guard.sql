-- Replaces the trigger function with transaction-scoped identity locks to serialize concurrent device inserts.
create or replace function private.flag_duplicate_product_sync_insert()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare
  v_match public.products%rowtype;
  v_pending public.sync_inbox%rowtype;
  v_conflict_id uuid;
  v_match_kind text;
  v_barcode text := nullif(btrim(new.payload->>'barcode'),'');
  v_sku text := nullif(btrim(new.payload->>'sku'),'');
begin
  if new.entity_table <> 'products' or new.operation <> 'insert'
     or new.status <> 'queued' or jsonb_typeof(new.payload) <> 'object' then
    return new;
  end if;
  if v_barcode is not null then
    perform pg_advisory_xact_lock(hashtextextended(new.store_id::text || '|product-barcode|' || v_barcode,0));
  end if;
  if v_sku is not null then
    perform pg_advisory_xact_lock(hashtextextended(new.store_id::text || '|product-sku|' || v_sku,0));
  end if;

  select si.* into v_pending
  from public.sync_inbox si
  where si.store_id=new.store_id and si.entity_table='products'
    and si.operation='insert' and si.status='queued' and si.id<>new.id
    and ((v_barcode is not null and nullif(btrim(si.payload->>'barcode'),'')=v_barcode)
      or (v_sku is not null and nullif(btrim(si.payload->>'sku'),'')=v_sku))
  order by si.received_at,si.id
  limit 1 for update;

  if found then
    v_match_kind := case
      when v_barcode is not null and nullif(btrim(v_pending.payload->>'barcode'),'')=v_barcode then 'barcode'
      else 'sku'
    end;
    insert into public.sync_conflicts(store_id,inbox_id,entity_table,entity_id,base_revision,server_revision,client_payload,server_payload)
    values(new.store_id,new.id,'products',new.entity_id,new.base_revision,null,new.payload,v_pending.payload)
    returning id into v_conflict_id;
    update public.sync_inbox set status='conflict',processed_at=now(),
      result=jsonb_build_object('reason','product_identity_duplicate_pending','conflict_id',v_conflict_id,
        'matched_by',v_match_kind,'matched_product_id',v_pending.entity_id)
    where id=new.id;
    return new;
  end if;

  select p.* into v_match
  from public.products p
  where p.store_id=new.store_id and p.deleted_at is null and p.id<>new.entity_id
    and ((v_barcode is not null and p.barcode=v_barcode) or (v_sku is not null and p.sku=v_sku))
  order by case when v_barcode is not null and p.barcode=v_barcode then 0 else 1 end,p.id
  limit 1 for update;
  if found then
    v_match_kind := case when v_barcode is not null and v_match.barcode=v_barcode then 'barcode' else 'sku' end;
    insert into public.sync_conflicts(store_id,inbox_id,entity_table,entity_id,base_revision,server_revision,client_payload,server_payload)
    values(new.store_id,new.id,'products',new.entity_id,new.base_revision,v_match.revision,new.payload,to_jsonb(v_match))
    returning id into v_conflict_id;
    update public.sync_inbox set status='conflict',processed_at=now(),
      result=jsonb_build_object('reason','product_identity_duplicate','conflict_id',v_conflict_id,
        'matched_by',v_match_kind,'matched_product_id',v_match.id)
    where id=new.id;
  end if;
  return new;
end;
$function$;
