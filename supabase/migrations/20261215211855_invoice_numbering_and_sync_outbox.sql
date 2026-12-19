
create or replace function private.next_invoice_number(p_store_id uuid, p_invoice_kind text, p_year integer)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_number bigint;
begin
  if p_year is null or p_year < 1 or p_year > 9999 then
    raise exception 'invalid_sequence_year';
  end if;
  if p_invoice_kind not in ('sale','purchase','sale_return','purchase_return') then
    raise exception 'invalid_invoice_kind';
  end if;
  if not private.has_store_role(p_store_id,array['owner','admin','manager','cashier']::text[]) then
    raise exception 'not_authorized';
  end if;

  insert into public.invoice_sequences(store_id,invoice_kind,sequence_year,last_number)
  values (p_store_id,p_invoice_kind,p_year,1)
  on conflict (store_id,invoice_kind,sequence_year)
  do update set last_number=public.invoice_sequences.last_number+1,
                updated_at=now()
  returning last_number into v_number;

  return p_year::text || '-' || lpad(v_number::text,6,'0');
end;
$$;

revoke all on function private.next_invoice_number(uuid,text,integer) from public, anon, authenticated;
revoke all on function public.allocate_invoice_number(uuid,text,integer) from public, anon;
grant execute on function public.allocate_invoice_number(uuid,text,integer) to authenticated;

create sequence if not exists private.sync_event_seq;

create or replace function private.capture_sync_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb;
  v_store_id uuid;
  v_entity_id uuid;
  v_device_id uuid;
  v_operation text;
begin
  v_row := case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end;

  if tg_table_name='stores' then
    v_store_id := (v_row->>'id')::uuid;
  else
    v_store_id := (v_row->>'store_id')::uuid;
  end if;

  v_entity_id := coalesce((v_row->>'id')::uuid,v_store_id);
  v_device_id := nullif(v_row->>'device_id','')::uuid;
  v_operation := case when tg_op='INSERT' then 'insert'
                      when tg_op='UPDATE' then 'update'
                      else 'delete' end;

  if v_store_id is null or v_entity_id is null then
    raise exception 'sync_event_missing_identity';
  end if;
  if not private.has_store_role(v_store_id,array['owner','admin','manager','cashier']::text[]) then
    raise exception 'not_authorized_for_sync_event';
  end if;

  insert into public.sync_changes(
    store_id,entity_table,entity_id,operation,revision,device_id,actor_user_id,payload
  ) values (
    v_store_id,tg_table_name,v_entity_id,v_operation,
    nextval('private.sync_event_seq'::regclass),
    v_device_id,(select auth.uid()),v_row
  );

  return case when tg_op='DELETE' then old else new end;
end;
$$;

revoke all on function private.capture_sync_change() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array[
    'stores','store_members','devices','product_categories','products',
    'stock_movements','suppliers','invoices','invoice_items','payments',
    'payment_allocations','checks','store_expenses','staff',
    'staff_transactions','staff_personal_expenses','store_settings'
  ]
  loop
    execute format('drop trigger if exists capture_sync_change on public.%I',t);
    execute format(
      'create trigger capture_sync_change after insert or update or delete on public.%I for each row execute function private.capture_sync_change()',t
    );
  end loop;
end $$;

create index if not exists sync_changes_store_cursor_idx
  on public.sync_changes(store_id,revision);
