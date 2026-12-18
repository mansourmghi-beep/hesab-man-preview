create or replace function private.flag_duplicate_product_sync_insert()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare
  v_match public.products%rowtype;
  v_conflict_id uuid;
  v_match_kind text;
begin
  if new.entity_table <> 'products' or new.operation <> 'insert'
     or new.status <> 'queued' or jsonb_typeof(new.payload) <> 'object' then
    return new;
  end if;

  select p.* into v_match
  from public.products p
  where p.store_id = new.store_id and p.deleted_at is null
    and p.id <> new.entity_id
    and (
      (nullif(btrim(new.payload->>'barcode'),'') is not null
       and p.barcode = nullif(btrim(new.payload->>'barcode'),''))
      or
      (nullif(btrim(new.payload->>'sku'),'') is not null
       and p.sku = nullif(btrim(new.payload->>'sku'),''))
    )
  order by case
    when nullif(btrim(new.payload->>'barcode'),'') is not null
      and p.barcode = nullif(btrim(new.payload->>'barcode'),'') then 0
    else 1 end, p.id
  limit 1 for update;

  if found then
    v_match_kind := case
      when nullif(btrim(new.payload->>'barcode'),'') is not null
       and v_match.barcode = nullif(btrim(new.payload->>'barcode'),'') then 'barcode'
      else 'sku'
    end;
    insert into public.sync_conflicts(
      store_id,inbox_id,entity_table,entity_id,base_revision,
      server_revision,client_payload,server_payload
    ) values (
      new.store_id,new.id,'products',new.entity_id,new.base_revision,
      v_match.revision,new.payload,to_jsonb(v_match)
    ) returning id into v_conflict_id;

    update public.sync_inbox
    set status='conflict', processed_at=now(),
        result=jsonb_build_object(
          'reason','product_identity_duplicate',
          'conflict_id',v_conflict_id,
          'matched_by',v_match_kind,
          'matched_product_id',v_match.id
        )
    where id=new.id;
  end if;
  return new;
end;
$function$;

drop trigger if exists sync_inbox_product_identity_conflict on public.sync_inbox;
create trigger sync_inbox_product_identity_conflict
after insert on public.sync_inbox
for each row execute function private.flag_duplicate_product_sync_insert();

revoke all on function private.flag_duplicate_product_sync_insert() from public, anon, authenticated;