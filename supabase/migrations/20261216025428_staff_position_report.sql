create or replace function public.staff_position_report(p_store_id uuid)
returns table(
  staff_id uuid,
  staff_name text,
  phone text,
  role_title text,
  is_active boolean,
  gross_earnings_toman bigint,
  deductions_toman bigint,
  net_obligations_toman bigint,
  cleared_payments_toman bigint,
  pending_cheques_toman bigint,
  payable_balance_toman bigint,
  advance_balance_toman bigint,
  personal_expenses_toman bigint
)
language plpgsql
stable
security invoker
set search_path to ''
as $function$
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode='28000';
  end if;
  if not private.has_store_role(p_store_id,array['owner','admin','manager']::text[]) then
    raise exception 'payroll_report_manager_role_required' using errcode='42501';
  end if;

  return query
  with ledger as (
    select
      st.staff_id,
      coalesce(sum(st.amount_toman) filter (where st.entry_type in ('salary','commission','bonus','benefit')),0)::bigint as gross_earnings,
      coalesce(sum(st.amount_toman) filter (where st.entry_type='deduction'),0)::bigint as deductions,
      coalesce(sum(st.amount_toman) filter (where st.entry_type='payment' and p.is_cleared is true),0)::bigint as cleared_payments,
      coalesce(sum(st.amount_toman) filter (where st.entry_type='payment' and p.is_cleared is false and p.method='cheque'),0)::bigint as pending_cheques
    from public.staff_transactions st
    left join public.payments p
      on p.id=st.payment_id
     and p.store_id=st.store_id
     and p.deleted_at is null
    where st.store_id=p_store_id and st.deleted_at is null
    group by st.staff_id
  ),
  personal as (
    select spe.staff_id,coalesce(sum(spe.amount_toman),0)::bigint as personal_expenses
    from public.staff_personal_expenses spe
    where spe.store_id=p_store_id and spe.deleted_at is null and spe.staff_id is not null
    group by spe.staff_id
  )
  select
    s.id,s.name,s.phone,s.role_title,s.is_active,
    coalesce(l.gross_earnings,0),
    coalesce(l.deductions,0),
    coalesce(l.gross_earnings,0)-coalesce(l.deductions,0),
    coalesce(l.cleared_payments,0),
    coalesce(l.pending_cheques,0),
    greatest(coalesce(l.gross_earnings,0)-coalesce(l.deductions,0)-coalesce(l.cleared_payments,0),0),
    greatest(coalesce(l.cleared_payments,0)-(coalesce(l.gross_earnings,0)-coalesce(l.deductions,0)),0),
    coalesce(p.personal_expenses,0)
  from public.staff s
  left join ledger l on l.staff_id=s.id
  left join personal p on p.staff_id=s.id
  where s.store_id=p_store_id and s.deleted_at is null
  order by s.is_active desc,s.name;
end;
$function$;

revoke all on function public.staff_position_report(uuid) from public,anon;
grant execute on function public.staff_position_report(uuid) to authenticated;