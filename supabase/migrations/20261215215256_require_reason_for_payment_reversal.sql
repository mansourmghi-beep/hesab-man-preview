
create or replace function private.reverse_invoice_payment_core(
  p_payment_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_payment public.payments%rowtype;
  v_reversal_id uuid;
  v_invoice record;
  v_check_status text;
  v_reason text;
begin
  v_reason := nullif(btrim(p_reason), '');
  if v_reason is null or length(v_reason) > 500 then
    raise exception 'invalid_reversal_reason';
  end if;

  select * into v_payment
  from public.payments
  where id = p_payment_id and deleted_at is null
  for update;

  if not found then
    raise exception 'payment_not_found';
  end if;

  if not private.has_store_role(v_payment.store_id, array['owner','admin','manager']::text[]) then
    raise exception 'not_authorized';
  end if;

  if v_payment.payment_kind = 'reversal' or v_payment.reversal_of_payment_id is not null then
    raise exception 'cannot_reverse_a_reversal';
  end if;

  if exists (
    select 1
    from public.payments rv
    where rv.store_id = v_payment.store_id
      and rv.reversal_of_payment_id = p_payment_id
      and rv.deleted_at is null
  ) then
    raise exception 'payment_already_reversed';
  end if;

  if v_payment.method = 'cheque' then
    select c.status into v_check_status
    from public.checks c
    where c.payment_id = p_payment_id
      and c.store_id = v_payment.store_id
      and c.deleted_at is null;

    if v_check_status is distinct from 'cleared' then
      raise exception 'cheque_must_be_cleared_before_reversal';
    end if;
  elsif not v_payment.is_cleared then
    raise exception 'payment_not_cleared';
  end if;

  insert into public.payments(
    store_id, payment_kind, method, amount_toman, paid_at, is_cleared,
    reference_number, counterparty_name_snapshot, notes, created_by,
    reversal_of_payment_id, reversal_reason
  ) values (
    v_payment.store_id, 'reversal', v_payment.method, v_payment.amount_toman,
    now(), true, v_payment.reference_number, v_payment.counterparty_name_snapshot,
    'برگشت پرداخت: ' || v_reason,
    (select auth.uid()), p_payment_id, v_reason
  )
  returning id into v_reversal_id;

  for v_invoice in
    select distinct invoice_id
    from public.payment_allocations
    where payment_id = p_payment_id
      and store_id = v_payment.store_id
  loop
    perform private.recalculate_invoice_settlement(v_invoice.invoice_id);
  end loop;

  insert into public.audit_logs(
    store_id, actor_user_id, action, entity_table, entity_id, before_data, after_data
  ) values (
    v_payment.store_id, (select auth.uid()), 'reverse_payment', 'payments', p_payment_id,
    jsonb_build_object('amount_toman', v_payment.amount_toman, 'payment_kind', v_payment.payment_kind),
    jsonb_build_object('reversal_payment_id', v_reversal_id, 'reason', v_reason)
  );

  return jsonb_build_object(
    'original_payment_id', p_payment_id,
    'reversal_payment_id', v_reversal_id,
    'status', 'reversed'
  );
end;
$function$;

revoke all on function private.reverse_invoice_payment_core(uuid,text) from public, anon;
grant execute on function private.reverse_invoice_payment_core(uuid,text) to authenticated;

create or replace function public.reverse_invoice_payment(
  p_payment_id uuid,
  p_reason text default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $function$
  select private.reverse_invoice_payment_core(p_payment_id, p_reason);
$function$;

revoke all on function public.reverse_invoice_payment(uuid,text) from public, anon;
grant execute on function public.reverse_invoice_payment(uuid,text) to authenticated;
