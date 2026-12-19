
create or replace view public.cashflow_ledger
with (security_invoker = true)
as
select
  p.id as payment_id,
  p.store_id,
  p.paid_at as occurred_at,
  p.method,
  p.payment_kind,
  case
    when p.payment_kind = 'reversal' then
      case
        when original.payment_kind in ('receipt','debt_collection','refund_in') then 'outflow'
        when original.payment_kind in ('supplier_payment','refund_out','expense_payment','staff_payment') then 'inflow'
        else 'excluded'
      end
    when p.payment_kind in ('receipt','debt_collection','refund_in') then 'inflow'
    when p.payment_kind in ('supplier_payment','refund_out','expense_payment','staff_payment') then 'outflow'
    else 'excluded'
  end as direction,
  case
    when p.payment_kind = 'reversal' then
      case
        when original.payment_kind in ('receipt','debt_collection','refund_in') then -p.amount_toman
        when original.payment_kind in ('supplier_payment','refund_out','expense_payment','staff_payment') then p.amount_toman
        else 0
      end
    when p.payment_kind in ('receipt','debt_collection','refund_in') then p.amount_toman
    when p.payment_kind in ('supplier_payment','refund_out','expense_payment','staff_payment') then -p.amount_toman
    else 0
  end::bigint as signed_amount_toman,
  p.amount_toman,
  p.is_cleared,
  p.reference_number,
  p.counterparty_name_snapshot,
  p.notes,
  p.reversal_of_payment_id,
  p.reversal_reason,
  original.payment_kind as reversed_payment_kind,
  coalesce(ch.status = 'cleared', p.is_cleared) as cleared_by_bank
from public.payments p
left join public.payments original
  on original.id = p.reversal_of_payment_id
 and original.store_id = p.store_id
left join public.checks ch
  on ch.payment_id = p.id
 and ch.store_id = p.store_id
 and ch.deleted_at is null
where p.deleted_at is null
  and (
    p.is_cleared = true
    or ch.status = 'cleared'
  )
  and (
    p.payment_kind <> 'reversal'
    or exists (
      select 1 from public.payments orig
      where orig.id = p.reversal_of_payment_id
        and orig.store_id = p.store_id
        and orig.deleted_at is null
        and (orig.is_cleared = true or exists (
          select 1 from public.checks och
          where och.payment_id = orig.id
            and och.store_id = orig.store_id
            and och.deleted_at is null
            and och.status = 'cleared'
        ))
    )
  );
grant select on public.cashflow_ledger to authenticated;
