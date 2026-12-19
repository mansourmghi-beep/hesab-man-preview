create or replace function public.cashflow_period_report(
  p_store_id uuid,
  p_from date,
  p_to date,
  p_group text default 'day'
)
returns table (
  period_start date,
  cash_inflow_toman numeric,
  cash_outflow_toman numeric,
  net_cashflow_toman numeric,
  recorded_expenses_toman numeric,
  expense_count bigint
)
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $function$
declare
  v_timezone text;
begin
  if p_store_id is null or p_from is null or p_to is null then
    raise exception 'store and date range are required';
  end if;

  if p_from > p_to then
    raise exception 'start date must not be after end date';
  end if;

  if p_to - p_from > 3660 then
    raise exception 'date range cannot exceed 10 years';
  end if;

  if p_group not in ('day', 'month') then
    raise exception 'group must be day or month';
  end if;

  select s.timezone
    into v_timezone
  from public.stores s
  where s.id = p_store_id
    and s.deleted_at is null;

  if v_timezone is null then
    raise exception 'store not found or access denied';
  end if;

  return query
  with period_list as (
    select distinct
      case
        when p_group = 'month' then date_trunc('month', d)::date
        else d::date
      end as bucket
    from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') as g(d)
  ),
  ledger_totals as (
    select
      case
        when p_group = 'month' then date_trunc('month', timezone(v_timezone, l.occurred_at))::date
        else timezone(v_timezone, l.occurred_at)::date
      end as bucket,
      coalesce(sum(l.signed_amount_toman) filter (where l.direction = 'inflow'), 0)::numeric as cash_in,
      coalesce(sum(-l.signed_amount_toman) filter (where l.direction = 'outflow'), 0)::numeric as cash_out,
      coalesce(sum(l.signed_amount_toman), 0)::numeric as net
    from public.cashflow_ledger l
    where l.store_id = p_store_id
      and timezone(v_timezone, l.occurred_at)::date between p_from and p_to
    group by 1
  ),
  expense_totals as (
    select
      case
        when p_group = 'month' then date_trunc('month', timezone(v_timezone, e.incurred_at))::date
        else timezone(v_timezone, e.incurred_at)::date
      end as bucket,
      coalesce(sum(e.amount_toman), 0)::numeric as expense_total,
      count(*)::bigint as expense_rows
    from public.store_expenses e
    where e.store_id = p_store_id
      and e.deleted_at is null
      and timezone(v_timezone, e.incurred_at)::date between p_from and p_to
    group by 1
  )
  select
    pl.bucket,
    coalesce(lt.cash_in, 0),
    coalesce(lt.cash_out, 0),
    coalesce(lt.net, 0),
    coalesce(et.expense_total, 0),
    coalesce(et.expense_rows, 0)
  from period_list pl
  left join ledger_totals lt on lt.bucket = pl.bucket
  left join expense_totals et on et.bucket = pl.bucket
  order by pl.bucket;
end;
$function$;

revoke all on function public.cashflow_period_report(uuid, date, date, text) from public, anon;
grant execute on function public.cashflow_period_report(uuid, date, date, text) to authenticated;