
create table if not exists public.device_sync_deliveries (
 store_id uuid not null references public.stores(id) on delete cascade,
 device_id uuid not null references public.devices(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 delivered_revision bigint not null default 0 check(delivered_revision>=0),
 updated_at timestamptz not null default now(),
 primary key(store_id,device_id,user_id)
);
alter table public.device_sync_deliveries enable row level security;
revoke all on public.device_sync_deliveries from public,anon,authenticated;

create or replace function private.pull_device_sync_page_core(
 p_store_id uuid,p_device_id uuid,p_after_revision bigint,p_limit integer
) returns jsonb
language plpgsql security definer set search_path=''
as $function$
declare
 v_user_id uuid:=auth.uid();
 v_rows jsonb;
 v_last bigint;
 v_current bigint;
begin
 if v_user_id is null then raise exception 'authentication_required'; end if;
 if p_after_revision is null or p_after_revision<0 then raise exception 'invalid_sync_cursor'; end if;
 if p_limit is null or p_limit<1 or p_limit>1000 then raise exception 'invalid_page_size'; end if;
 if not private.is_store_member(p_store_id) then raise exception 'not_authorized'; end if;
 if not exists(select 1 from public.devices d where d.id=p_device_id and d.store_id=p_store_id and d.user_id=v_user_id and d.deleted_at is null) then
  raise exception 'device_not_owned';
 end if;

 select coalesce(max(last_revision),0) into v_current
 from public.device_sync_cursors
 where store_id=p_store_id and device_id=p_device_id and user_id=v_user_id;

 if p_after_revision>v_current then
  raise exception 'client_cursor_ahead_of_acknowledged_cursor';
 end if;

 select coalesce(jsonb_agg(to_jsonb(page_row) order by page_row.revision),'[]'::jsonb),
        coalesce(max(page_row.revision),p_after_revision)
 into v_rows,v_last
 from (
  select sc.revision,sc.entity_table,sc.entity_id,sc.operation,
         sc.device_id,sc.actor_user_id,sc.payload,sc.created_at
  from public.sync_changes sc
  where sc.store_id=p_store_id and sc.revision>p_after_revision
  order by sc.revision limit p_limit
 ) page_row;

 insert into public.device_sync_deliveries(store_id,device_id,user_id,delivered_revision,updated_at)
 values(p_store_id,p_device_id,v_user_id,v_last,now())
 on conflict(store_id,device_id,user_id)
 do update set delivered_revision=greatest(public.device_sync_deliveries.delivered_revision,excluded.delivered_revision),
               updated_at=now();

 update public.devices set last_seen_at=now(),updated_at=now()
 where id=p_device_id and store_id=p_store_id and user_id=v_user_id;

 return jsonb_build_object('store_id',p_store_id,'device_id',p_device_id,
  'after_revision',p_after_revision,'next_revision',v_last,
  'has_more',(select exists(select 1 from public.sync_changes where store_id=p_store_id and revision>v_last)),
  'changes',v_rows);
end;
$function$;

create or replace function public.pull_device_sync_page(
 p_store_id uuid,p_device_id uuid,p_after_revision bigint default 0,p_limit integer default 500
) returns jsonb
language sql security invoker set search_path='public','pg_temp'
as $function$
 select private.pull_device_sync_page_core(p_store_id,p_device_id,p_after_revision,p_limit);
$function$;

create or replace function private.ack_device_sync_core(
 p_store_id uuid,p_device_id uuid,p_last_revision bigint
) returns bigint
language plpgsql security definer set search_path=''
as $function$
declare
 v_user_id uuid:=auth.uid();
 v_delivered bigint;
 v_saved bigint;
begin
 if v_user_id is null then raise exception 'authentication_required'; end if;
 if p_last_revision is null or p_last_revision<0 then raise exception 'invalid_sync_cursor'; end if;
 if not exists(select 1 from public.devices d where d.id=p_device_id and d.store_id=p_store_id and d.user_id=v_user_id and d.deleted_at is null for update) then
  raise exception 'device_not_owned';
 end if;
 if not private.is_store_member(p_store_id) then raise exception 'not_authorized'; end if;

 select delivered_revision into v_delivered
 from public.device_sync_deliveries
 where store_id=p_store_id and device_id=p_device_id and user_id=v_user_id
 for update;
 if not found or p_last_revision>v_delivered then
  raise exception 'cannot_acknowledge_revision_not_delivered';
 end if;

 insert into public.device_sync_cursors(store_id,device_id,user_id,last_revision)
 values(p_store_id,p_device_id,v_user_id,p_last_revision)
 on conflict(store_id,device_id,user_id)
 do update set last_revision=greatest(public.device_sync_cursors.last_revision,excluded.last_revision),
               updated_at=now()
 returning last_revision into v_saved;

 update public.devices set last_sync_at=now(),last_seen_at=now(),updated_at=now()
 where id=p_device_id and store_id=p_store_id and user_id=v_user_id;

 return v_saved;
end;
$function$;

revoke all on function private.pull_device_sync_page_core(uuid,uuid,bigint,integer) from public,anon,authenticated;
revoke all on function public.pull_device_sync_page(uuid,uuid,bigint,integer) from public,anon;
revoke all on function private.ack_device_sync_core(uuid,uuid,bigint) from public,anon,authenticated;
revoke all on function public.ack_device_sync(uuid,uuid,bigint) from public,anon;
grant execute on function public.pull_device_sync_page(uuid,uuid,bigint,integer) to authenticated;
grant execute on function public.ack_device_sync(uuid,uuid,bigint) to authenticated;
