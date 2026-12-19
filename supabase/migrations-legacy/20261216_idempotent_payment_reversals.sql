-- Idempotent server replay for offline append-only payment reversals.
-- The existing private reversal core remains the sole authority for ledger,
-- linked expense/staff corrections, audit logs, and invoice settlement updates.

create table if not exists private.payment_reversal_requests (
  command_id uuid primary key,
  store_id uuid not null,
  actor_user_id uuid not null,
  payment_id uuid not null,
  reason text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);

alter table private.payment_reversal_requests enable row level security;
revoke all on table private.payment_reversal_requests from public, anon, authenticated;

create or replace function public.reverse_invoice_payment_idempotent(
  p_command_id uuid,
  p_payment_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_store_id uuid;
  v_reason text;
  v_existing private.payment_reversal_requests%rowtype;
  v_result jsonb;
begin
  if v_actor is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if p_command_id is null or p_payment_id is null then
    raise exception 'payment_reversal_identity_required' using errcode = '22023';
  end if;

  v_reason := nullif(pg_catalog.btrim(p_reason), '');
  if v_reason is null or pg_catalog.length(v_reason) > 500 then
    raise exception 'invalid_reversal_reason' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_command_id::text, 0)
  );

  select p.store_id into v_store_id
  from public.payments p
  where p.id = p_payment_id and p.deleted_at is null;

  if v_store_id is null then
    raise exception 'payment_not_found' using errcode = 'P0001';
  end if;
  if not private.has_store_role(v_store_id, array['owner','admin','manager']::text[]) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  select * into v_existing
  from private.payment_reversal_requests
  where command_id = p_command_id;

  if found then
    if v_existing.store_id <> v_store_id
      or v_existing.actor_user_id <> v_actor
      or v_existing.payment_id <> p_payment_id
      or v_existing.reason <> v_reason then
      raise exception 'payment_reversal_idempotency_mismatch' using errcode = '22023';
    end if;
    return v_existing.result;
  end if;

  -- This core locks the original payment, rejects non-cleared or already
  -- reversed payments, creates the immutable reversal payment, and recalculates
  -- every invoice allocated to the original payment.
  v_result := private.reverse_invoice_payment_core(p_payment_id, v_reason);

  insert into private.payment_reversal_requests(
    command_id, store_id, actor_user_id, payment_id, reason, result
  ) values (
    p_command_id, v_store_id, v_actor, p_payment_id, v_reason, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.reverse_invoice_payment_idempotent(uuid, uuid, text)
  from public, anon;
grant execute on function public.reverse_invoice_payment_idempotent(uuid, uuid, text)
  to authenticated;
