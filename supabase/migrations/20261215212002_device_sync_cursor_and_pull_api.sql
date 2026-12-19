
create table if not exists public.device_sync_cursors (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  device_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  last_revision bigint not null default 0 check (last_revision >= 0),
  updated_at timestamptz not null default now(),
  unique (store_id,device_id,user_id),
  foreign key (store_id,device_id) references public.devices(store_id,id) on delete cascade
);

alter table public.device_sync_cursors enable row level security;
revoke all on public.device_sync_cursors from anon,authenticated;
grant select on public.device_sync_cursors to authenticated;

create policy device_sync_cursors_select_own
on public.device_sync_cursors for select to authenticated
using (user_id=(select auth.uid()) and private.is_store_member(store_id));

create or replace function public.pull_sync_changes(
  p_store_id uuid,
  p_after_revision bigint default 0,
  p_limit integer default 500
)
returns table(
  revision bigint,
  entity_table text,
  entity_id uuid,
  operation text,
  device_id uuid,
  actor_user_id uuid,
  payload jsonb,
  created_at timestamptz
)
language plpgsql
stable
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then raise exception 'authentication_required'; end if;
  if not private.is_store_member(p_store_id) then raise exception 'not_authorized'; end if;
  if p_after_revision is null or p_after_revision<0 then raise exception 'invalid_sync_cursor'; end if;
  if p_limit is null or p_limit<1 or p_limit>1000 then raise exception 'invalid_page_size'; end if;

  return query
  select sc.revision,sc.entity_table,sc.entity_id,sc.operation,
         sc.device_id,sc.actor_user_id,sc.payload,sc.created_at
  from public.sync_changes sc
  where sc.store_id=p_store_id and sc.revision>p_after_revision
  order by sc.revision
  limit p_limit;
end;
$$;

create or replace function public.ack_device_sync(
  p_store_id uuid,
  p_device_id uuid,
  p_last_revision bigint
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device public.devices%rowtype;
  v_max_revision bigint;
  v_saved bigint;
begin
  if (select auth.uid()) is null then raise exception 'authentication_required'; end if;
  if p_last_revision is null or p_last_revision<0 then raise exception 'invalid_sync_cursor'; end if;

  select * into v_device
  from public.devices
  where id=p_device_id and store_id=p_store_id and user_id=(select auth.uid())
    and deleted_at is null
  for update;

  if not found then raise exception 'device_not_owned'; end if;
  if not private.is_store_member(p_store_id) then raise exception 'not_authorized'; end if;

  select coalesce(max(revision),0) into v_max_revision
  from public.sync_changes where store_id=p_store_id;
  if p_last_revision>v_max_revision then raise exception 'sync_cursor_ahead_of_server'; end if;

  insert into public.device_sync_cursors(store_id,device_id,user_id,last_revision)
  values(p_store_id,p_device_id,(select auth.uid()),p_last_revision)
  on conflict(store_id,device_id,user_id)
  do update set last_revision=greatest(public.device_sync_cursors.last_revision,excluded.last_revision),
                updated_at=now()
  returning last_revision into v_saved;

  update public.devices set last_sync_at=now(),updated_at=now()
  where id=p_device_id and store_id=p_store_id;

  return v_saved;
end;
$$;

revoke all on function public.pull_sync_changes(uuid,bigint,integer) from public,anon;
grant execute on function public.pull_sync_changes(uuid,bigint,integer) to authenticated;
revoke all on function public.ack_device_sync(uuid,uuid,bigint) from public,anon;
grant execute on function public.ack_device_sync(uuid,uuid,bigint) to authenticated;
