-- Idempotent server-side replay for offline check status transitions.
-- The client command UUID is the retry key; audit and invoice settlement remain
-- owned by the existing protected transition core.

create table if not exists private.check_transition_requests (
  command_id uuid primary key,
  store_id uuid not null,
  actor_user_id uuid not null,
  check_id uuid not null,
  new_status text not null,
  cleared_at timestamptz,
  result jsonb not null,
  created_at timestamptz not null default now()
);

alter table private.check_transition_requests enable row level security;
revoke all on table private.check_transition_requests from public, anon, authenticated;

create or replace function public.transition_check_idempotent(
  p_command_id uuid,
  p_check_id uuid,
  p_new_status text,
  p_cleared_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_store_id uuid;
  v_existing private.check_transition_requests%rowtype;
  v_result jsonb;
begin
  if v_actor is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if p_command_id is null or p_check_id is null then
    raise exception 'check_transition_identity_required' using errcode = '22023';
  end if;

  -- Serialize retries with the same command key before checking or applying it.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_command_id::text, 0)
  );

  select c.store_id into v_store_id
  from public.checks c
  where c.id = p_check_id and c.deleted_at is null;

  if v_store_id is null then
    raise exception 'check_not_found' using errcode = 'P0001';
  end if;
  if not private.has_store_role(v_store_id, array['owner','admin','manager']::text[]) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  select * into v_existing
  from private.check_transition_requests
  where command_id = p_command_id;

  if found then
    if v_existing.store_id is distinct from v_store_id
       or v_existing.actor_user_id is distinct from v_actor
       or v_existing.check_id is distinct from p_check_id
       or v_existing.new_status is distinct from p_new_status
       or v_existing.cleared_at is distinct from p_cleared_at then
      raise exception 'check_transition_idempotency_payload_mismatch'
        using errcode = '23505';
    end if;
    return v_existing.result;
  end if;

  -- Existing core locks the check, performs the one-way transition,
  -- recalculates linked invoice settlement, and writes the audit log.
  v_result := private.transition_check_core(p_check_id, p_new_status, p_cleared_at);

  insert into private.check_transition_requests(
    command_id, store_id, actor_user_id, check_id, new_status, cleared_at, result
  ) values (
    p_command_id, v_store_id, v_actor, p_check_id, p_new_status, p_cleared_at, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.transition_check_idempotent(uuid, uuid, text, timestamptz)
  from public, anon;
grant execute on function public.transition_check_idempotent(uuid, uuid, text, timestamptz)
  to authenticated;
