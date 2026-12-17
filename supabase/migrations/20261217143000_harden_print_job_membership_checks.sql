-- Ensure print-job device RPCs re-check active store membership.
begin;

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
  if not private.is_store_member(v_job.store_id) then
    raise exception 'store_membership_required' using errcode = '42501';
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
    null;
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
  if not private.is_store_member(v_job.store_id) then
    raise exception 'store_membership_required' using errcode = '42501';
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
  if not private.is_store_member(v_job.store_id) then
    raise exception 'store_membership_required' using errcode = '42501';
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

commit;
