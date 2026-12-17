-- Durable, device-targeted phone-to-Windows invoice print queue.
-- Apply only to the Hesab Man 21 staging project.
begin;

create table public.print_jobs (
  id uuid primary key,
  store_id uuid not null references public.stores(id) on delete restrict,
  invoice_id uuid not null,
  source_device_id uuid not null,
  target_device_id uuid not null,
  payload jsonb not null
    check (jsonb_typeof(payload) = 'object')
    check (octet_length(payload::text) <= 262144),
  paper_width_mm integer not null default 58
    check (paper_width_mm in (58, 80, 210)),
  status text not null default 'queued'
    check (status in ('queued', 'claimed', 'print_started', 'printed', 'failed', 'cancelled')),
  claim_token uuid,
  claimed_at timestamptz,
  print_started_at timestamptz,
  printed_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  last_error text check (last_error is null or char_length(last_error) <= 1000),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint print_jobs_store_invoice_fkey
    foreign key (store_id, invoice_id)
    references public.invoices(store_id, id) on delete restrict,
  constraint print_jobs_store_source_device_fkey
    foreign key (store_id, source_device_id)
    references public.devices(store_id, id) on delete restrict,
  constraint print_jobs_store_target_device_fkey
    foreign key (store_id, target_device_id)
    references public.devices(store_id, id) on delete restrict,
  constraint print_jobs_distinct_devices check (source_device_id <> target_device_id)
);

create index print_jobs_target_queue_idx
  on public.print_jobs (target_device_id, status, created_at);

create index print_jobs_store_invoice_idx
  on public.print_jobs (store_id, invoice_id, created_at desc);

alter table public.print_jobs enable row level security;

revoke all on table public.print_jobs from anon, authenticated;
grant select on table public.print_jobs to authenticated;

create policy print_jobs_device_or_manager_read
on public.print_jobs
for select
to authenticated
using (
  private.is_store_member(store_id)
  and (
    private.has_store_role(store_id, array['owner', 'admin', 'manager']::text[])
    or exists (
      select 1
      from public.devices d
      where d.store_id = print_jobs.store_id
        and d.user_id = (select auth.uid())
        and d.deleted_at is null
        and d.id in (print_jobs.source_device_id, print_jobs.target_device_id)
    )
  )
);

create or replace function public.enqueue_invoice_print_job(
  p_job_id uuid,
  p_store_id uuid,
  p_invoice_id uuid,
  p_source_device_id uuid,
  p_target_device_id uuid,
  p_payload jsonb,
  p_paper_width_mm integer default 58
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_existing public.print_jobs%rowtype;
begin
  if v_user_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if p_job_id is null or p_store_id is null or p_invoice_id is null
     or p_source_device_id is null or p_target_device_id is null then
    raise exception 'print_job_identifiers_required' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or octet_length(p_payload::text) > 262144 then
    raise exception 'invalid_print_payload' using errcode = '22023';
  end if;
  if p_paper_width_mm not in (58, 80, 210) then
    raise exception 'invalid_print_width' using errcode = '22023';
  end if;
  if not private.has_store_role(p_store_id, array['owner', 'admin', 'manager', 'cashier']::text[]) then
    raise exception 'store_role_not_allowed' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.devices d
    where d.id = p_source_device_id
      and d.store_id = p_store_id
      and d.user_id = v_user_id
      and d.deleted_at is null
  ) then
    raise exception 'source_device_not_owned' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.devices d
    where d.id = p_target_device_id
      and d.store_id = p_store_id
      and d.platform = 'windows'
      and d.deleted_at is null
  ) then
    raise exception 'target_must_be_active_windows_device' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.invoices i
    where i.id = p_invoice_id
      and i.store_id = p_store_id
      and i.deleted_at is null
      and i.status in ('posted', 'partially_paid', 'settled')
  ) then
    raise exception 'invoice_must_be_posted_before_printing' using errcode = '22023';
  end if;

  insert into public.print_jobs (
    id, store_id, invoice_id, source_device_id, target_device_id,
    payload, paper_width_mm, status, created_by
  ) values (
    p_job_id, p_store_id, p_invoice_id, p_source_device_id, p_target_device_id,
    p_payload, p_paper_width_mm, 'queued', v_user_id
  )
  on conflict (id) do nothing;

  select * into v_existing
  from public.print_jobs j
  where j.id = p_job_id
  for update;

  if v_existing.store_id <> p_store_id
     or v_existing.invoice_id <> p_invoice_id
     or v_existing.source_device_id <> p_source_device_id
     or v_existing.target_device_id <> p_target_device_id
     or v_existing.payload <> p_payload
     or v_existing.paper_width_mm <> p_paper_width_mm
     or v_existing.created_by <> v_user_id then
    raise exception 'print_job_idempotency_payload_mismatch' using errcode = '23505';
  end if;

  return p_job_id;
end;
$function$;

create or replace function public.claim_invoice_print_job(
  p_job_id uuid,
  p_target_device_id uuid,
  p_claim_token uuid
)
returns table (
  job_id uuid,
  store_id uuid,
  invoice_id uuid,
  payload jsonb,
  paper_width_mm integer,
  claim_token uuid,
  status text
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_job public.print_jobs%rowtype;
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null or p_claim_token is null then
    raise exception 'authentication_and_claim_token_required' using errcode = '28000';
  end if;

  select * into v_job
  from public.print_jobs j
  where j.id = p_job_id
    and j.target_device_id = p_target_device_id
  for update;

  if not found then
    raise exception 'print_job_not_found_for_device' using errcode = 'P0002';
  end if;

  if not exists (
    select 1 from public.devices d
    where d.id = p_target_device_id
      and d.store_id = v_job.store_id
      and d.user_id = v_user_id
      and d.platform = 'windows'
      and d.deleted_at is null
  ) then
    raise exception 'target_device_not_owned' using errcode = '42501';
  end if;

  if v_job.status = 'claimed' and v_job.claim_token = p_claim_token then
    null; -- Idempotent retry by the same device worker.
  elsif v_job.status = 'queued' then
    update public.print_jobs
    set status = 'claimed',
        claim_token = p_claim_token,
        claimed_at = now(),
        attempt_count = attempt_count + 1,
        updated_at = now()
    where id = p_job_id
    returning * into v_job;
  else
    raise exception 'print_job_not_claimable' using errcode = '55000';
  end if;

  return query select v_job.id, v_job.store_id, v_job.invoice_id,
                      v_job.payload, v_job.paper_width_mm,
                      v_job.claim_token, v_job.status;
end;
$function$;

create or replace function public.start_invoice_print_job(
  p_job_id uuid,
  p_target_device_id uuid,
  p_claim_token uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_job public.print_jobs%rowtype;
begin
  if v_user_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;

  select * into v_job
  from public.print_jobs j
  where j.id = p_job_id
    and j.target_device_id = p_target_device_id
  for update;

  if not found then
    raise exception 'print_job_not_found_for_device' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.devices d
    where d.id = p_target_device_id
      and d.store_id = v_job.store_id
      and d.user_id = v_user_id
      and d.platform = 'windows'
      and d.deleted_at is null
  ) then
    raise exception 'target_device_not_owned' using errcode = '42501';
  end if;
  if v_job.claim_token <> p_claim_token or p_claim_token is null then
    raise exception 'invalid_print_claim_token' using errcode = '42501';
  end if;

  if v_job.status = 'print_started' then
    return true;
  end if;
  if v_job.status <> 'claimed' then
    raise exception 'print_job_not_claimed' using errcode = '55000';
  end if;

  update public.print_jobs
  set status = 'print_started',
      print_started_at = now(),
      updated_at = now()
  where id = p_job_id;

  return true;
end;
$function$;

create or replace function public.finish_invoice_print_job(
  p_job_id uuid,
  p_target_device_id uuid,
  p_claim_token uuid,
  p_result text,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_job public.print_jobs%rowtype;
begin
  if v_user_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if p_result not in ('printed', 'failed') then
    raise exception 'invalid_print_result' using errcode = '22023';
  end if;
  if p_error is not null and char_length(p_error) > 1000 then
    raise exception 'print_error_too_long' using errcode = '22023';
  end if;

  select * into v_job
  from public.print_jobs j
  where j.id = p_job_id
    and j.target_device_id = p_target_device_id
  for update;

  if not found then
    raise exception 'print_job_not_found_for_device' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.devices d
    where d.id = p_target_device_id
      and d.store_id = v_job.store_id
      and d.user_id = v_user_id
      and d.platform = 'windows'
      and d.deleted_at is null
  ) then
    raise exception 'target_device_not_owned' using errcode = '42501';
  end if;
  if v_job.claim_token <> p_claim_token or p_claim_token is null then
    raise exception 'invalid_print_claim_token' using errcode = '42501';
  end if;

  if v_job.status = p_result then
    return true;
  end if;
  if v_job.status not in ('claimed', 'print_started') then
    raise exception 'print_job_already_finalized_or_not_claimed' using errcode = '55000';
  end if;

  update public.print_jobs
  set status = p_result,
      printed_at = case when p_result = 'printed' then now() else null end,
      last_error = case when p_result = 'failed' then p_error else null end,
      updated_at = now()
  where id = p_job_id;

  return true;
end;
$function$;

create or replace function private.broadcast_print_job_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform realtime.send(
    jsonb_build_object(
      'job_id', new.id,
      'target_device_id', new.target_device_id,
      'store_id', new.store_id
    ),
    'print_job_queued',
    'device:' || new.target_device_id::text || ':print-jobs',
    true
  );
  return new;
end;
$function$;

create trigger print_jobs_broadcast_after_insert
after insert on public.print_jobs
for each row execute function private.broadcast_print_job_insert();

alter table realtime.messages enable row level security;
grant select on table realtime.messages to authenticated;

create policy print_jobs_private_realtime_device_read
on realtime.messages
for select
to authenticated
using (
  case
    when realtime.topic() ~ '^device:[0-9a-fA-F-]{36}:print-jobs

revoke all on function public.enqueue_invoice_print_job(uuid, uuid, uuid, uuid, uuid, jsonb, integer) from public, anon;
revoke all on function public.claim_invoice_print_job(uuid, uuid, uuid) from public, anon;
revoke all on function public.start_invoice_print_job(uuid, uuid, uuid) from public, anon;
revoke all on function public.finish_invoice_print_job(uuid, uuid, uuid, text, text) from public, anon;
revoke all on function private.broadcast_print_job_insert() from public, anon, authenticated;

grant execute on function public.enqueue_invoice_print_job(uuid, uuid, uuid, uuid, uuid, jsonb, integer) to authenticated;
grant execute on function public.claim_invoice_print_job(uuid, uuid, uuid) to authenticated;
grant execute on function public.start_invoice_print_job(uuid, uuid, uuid) to authenticated;
grant execute on function public.finish_invoice_print_job(uuid, uuid, uuid, text, text) to authenticated;

commit;
 then
      exists (
        select 1
        from public.devices d
        where d.id = split_part(realtime.topic(), ':', 2)::uuid
          and d.deleted_at is null
          and private.is_store_member(d.store_id)
          and (
            d.user_id = (select auth.uid())
            or private.has_store_role(d.store_id, array['owner', 'admin', 'manager']::text[])
          )
      )
    else false
  end
);

revoke all on function public.enqueue_invoice_print_job(uuid, uuid, uuid, uuid, uuid, jsonb, integer) from public, anon;
revoke all on function public.claim_invoice_print_job(uuid, uuid, uuid) from public, anon;
revoke all on function public.start_invoice_print_job(uuid, uuid, uuid) from public, anon;
revoke all on function public.finish_invoice_print_job(uuid, uuid, uuid, text, text) from public, anon;
revoke all on function private.broadcast_print_job_insert() from public, anon, authenticated;

grant execute on function public.enqueue_invoice_print_job(uuid, uuid, uuid, uuid, uuid, jsonb, integer) to authenticated;
grant execute on function public.claim_invoice_print_job(uuid, uuid, uuid) to authenticated;
grant execute on function public.start_invoice_print_job(uuid, uuid, uuid) to authenticated;
grant execute on function public.finish_invoice_print_job(uuid, uuid, uuid, text, text) to authenticated;

commit;
