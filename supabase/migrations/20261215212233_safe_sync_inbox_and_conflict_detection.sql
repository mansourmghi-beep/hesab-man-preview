
create table if not exists public.sync_inbox (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  device_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  idempotency_key uuid not null,
  entity_table text not null,
  entity_id uuid not null,
  operation text not null check (operation in ('insert','update','delete')),
  base_revision bigint not null default 0 check (base_revision >= 0),
  payload jsonb not null,
  status text not null default 'queued'
    check (status in ('queued','conflict','accepted','rejected','applied')),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  result jsonb,
  unique(store_id,device_id,idempotency_key),
  foreign key(store_id,device_id) references public.devices(store_id,id) on delete restrict
);

create table if not exists public.sync_conflicts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  inbox_id uuid not null unique references public.sync_inbox(id) on delete cascade,
  entity_table text not null,
  entity_id uuid not null,
  base_revision bigint not null,
  server_revision bigint,
  client_payload jsonb not null,
  server_payload jsonb,
  status text not null default 'open' check(status in ('open','client_wins','server_wins','merged','discarded')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id)
);

alter table public.sync_inbox enable row level security;
alter table public.sync_conflicts enable row level security;
revoke all on public.sync_inbox,public.sync_conflicts from anon,authenticated;
grant select on public.sync_inbox,public.sync_conflicts to authenticated;

create policy sync_inbox_member_read on public.sync_inbox
for select to authenticated using(private.is_store_member(store_id));
create policy sync_conflicts_member_read on public.sync_conflicts
for select to authenticated using(private.is_store_member(store_id));

create or replace function public.receive_sync_batch(
  p_store_id uuid,
  p_device_id uuid,
  p_changes jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
  if not private.has_store_role(p_store_id,array['owner','admin','manager','cashier']::text[]) then
    raise exception 'not_authorized';
  end if;
  if not exists(select 1 from public.devices d
    where d.id=p_device_id and d.store_id=p_store_id
      and d.user_id=(select auth.uid()) and d.deleted_at is null) then
    raise exception 'device_not_owned';
  end if;
  if jsonb_typeof(p_changes)<>'array' or jsonb_array_length(p_changes)>100 then
    raise exception 'invalid_batch_size';
  end if;

  for v_change in select value from jsonb_array_elements(p_changes)
  loop
    v_table := v_change->>'entity_table';
    v_op := v_change->>'operation';
    v_id := nullif(v_change->>'entity_id','')::uuid;
    v_key := nullif(v_change->>'idempotency_key','')::uuid;
    v_base := coalesce((v_change->>'base_revision')::bigint,0);

    if v_table not in ('products','suppliers','staff','store_expenses','invoices') then
      raise exception 'unsupported_sync_entity %',v_table;
    end if;
    if v_op not in ('insert','update','delete') or v_id is null or v_key is null or v_base<0 then
      raise exception 'invalid_sync_change';
    end if;
    if jsonb_typeof(v_change->'payload')<>'object'
       or (v_change->'payload'->>'id')::uuid is distinct from v_id
       or (v_change->'payload'->>'store_id')::uuid is distinct from p_store_id then
      raise exception 'sync_payload_identity_mismatch';
    end if;

    select id into v_existing from public.sync_inbox
    where store_id=p_store_id and device_id=p_device_id and idempotency_key=v_key;
    if v_existing is not null then
      v_received:=v_received+1;
      continue;
    end if;

    v_current:=null;
    v_server:=null;
    if v_op in ('update','delete') then
      execute format('select revision,to_jsonb(t) from public.%I t where id=$1 and store_id=$2 and deleted_at is null',v_table)
      into v_current,v_server using v_id,p_store_id;
      if v_current is null then
        v_status:='conflict';
      elsif v_current<>v_base then
        v_status:='conflict';
      else
        v_status:='queued';
      end if;
    else
      execute format('select to_jsonb(t) from public.%I t where id=$1 and store_id=$2',v_table)
      into v_server using v_id,p_store_id;
      v_status:=case when v_server is null then 'queued' else 'conflict' end;
    end if;

    insert into public.sync_inbox(
      store_id,device_id,actor_user_id,idempotency_key,entity_table,entity_id,
      operation,base_revision,payload,status
    ) values (
      p_store_id,p_device_id,(select auth.uid()),v_key,v_table,v_id,
      v_op,v_base,v_change->'payload',v_status
    ) returning id into v_inbox_id;

    if v_status='conflict' then
      insert into public.sync_conflicts(
        store_id,inbox_id,entity_table,entity_id,base_revision,server_revision,
        client_payload,server_payload
      ) values (
        p_store_id,v_inbox_id,v_table,v_id,v_base,v_current,
        v_change->'payload',v_server
      );
      v_conflicts:=v_conflicts+1;
    end if;
    v_received:=v_received+1;
  end loop;

  return jsonb_build_object('received',v_received,'conflicts',v_conflicts);
end;
$$;

revoke all on function public.receive_sync_batch(uuid,uuid,jsonb) from public,anon;
grant execute on function public.receive_sync_batch(uuid,uuid,jsonb) to authenticated;
