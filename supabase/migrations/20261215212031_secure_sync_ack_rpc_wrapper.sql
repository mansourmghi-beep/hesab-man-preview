
create or replace function private.ack_device_sync_core(
  p_store_id uuid,p_device_id uuid,p_last_revision bigint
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
  where id=p_device_id and store_id=p_store_id
    and user_id=(select auth.uid()) and deleted_at is null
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

  return v_saved;
end;
$$;

revoke all on function private.ack_device_sync_core(uuid,uuid,bigint) from public,anon;
grant execute on function private.ack_device_sync_core(uuid,uuid,bigint) to authenticated;

create or replace function public.ack_device_sync(
  p_store_id uuid,p_device_id uuid,p_last_revision bigint
)
returns bigint
language sql
security invoker
set search_path = ''
as $$
  select private.ack_device_sync_core(p_store_id,p_device_id,p_last_revision);
$$;

revoke all on function public.ack_device_sync(uuid,uuid,bigint) from public,anon;
grant execute on function public.ack_device_sync(uuid,uuid,bigint) to authenticated;
