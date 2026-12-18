create or replace function private.resolve_sync_conflict_core(p_conflict_id uuid, p_resolution text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conflict public.sync_conflicts%rowtype;
  v_inbox public.sync_inbox%rowtype;
  v_actor uuid := auth.uid();
begin
  if v_actor is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;
  if p_resolution not in ('server_wins','discarded') then
    raise exception 'only server_wins or discarded can be finalized safely at this stage' using errcode = '22023';
  end if;

  select * into v_conflict
  from public.sync_conflicts
  where id = p_conflict_id
  for update;

  if not found then
    raise exception 'conflict not found' using errcode = 'P0002';
  end if;
  if not private.has_store_role(v_conflict.store_id, array['owner','admin','manager']) then
    raise exception 'insufficient store role' using errcode = '42501';
  end if;
  if v_conflict.status <> 'open' then
    raise exception 'conflict is already resolved' using errcode = '55000';
  end if;

  select * into v_inbox
  from public.sync_inbox
  where id = v_conflict.inbox_id
  for update;

  if not found or v_inbox.status <> 'conflict' then
    raise exception 'inbox item is not in conflict state' using errcode = '55000';
  end if;

  update public.sync_conflicts
  set status = p_resolution,
      resolved_at = now(),
      resolved_by = v_actor
  where id = p_conflict_id;

  update public.sync_inbox
  set status = 'rejected',
      processed_at = now(),
      result = jsonb_build_object(
        'resolution', p_resolution,
        'reason', 'client payload was not applied; server state retained',
        'resolved_by', v_actor
      )
  where id = v_inbox.id;

  insert into public.audit_logs
    (store_id, actor_user_id, device_id, action, entity_table, entity_id, before_data, after_data)
  values
    (v_conflict.store_id, v_actor, v_inbox.device_id, 'sync_conflict_' || p_resolution,
     v_conflict.entity_table, v_conflict.entity_id,
     jsonb_build_object('conflict_status','open','inbox_status','conflict'),
     jsonb_build_object('conflict_status',p_resolution,'inbox_status','rejected'));

  return jsonb_build_object('conflict_id',p_conflict_id,'resolution',p_resolution,'client_change_applied',false);
end;
$$;

revoke all on function private.resolve_sync_conflict_core(uuid,text) from public, anon, authenticated;
grant execute on function private.resolve_sync_conflict_core(uuid,text) to authenticated;

create or replace function public.resolve_sync_conflict(p_conflict_id uuid, p_resolution text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.resolve_sync_conflict_core(p_conflict_id, p_resolution);
$$;

revoke all on function public.resolve_sync_conflict(uuid,text) from public, anon;
grant execute on function public.resolve_sync_conflict(uuid,text) to authenticated;