
create or replace function private.guard_invoice_mutation()
returns trigger language plpgsql set search_path = '' as $$
declare v_status text;
begin
  if tg_op='INSERT' then
    if new.status <> 'draft' then raise exception 'invoice_must_start_as_draft'; end if;
    return new;
  end if;
  if tg_op='DELETE' then
    if old.status <> 'draft' then raise exception 'posted_invoice_is_immutable_use_reversal'; end if;
    return old;
  end if;
  if old.status <> 'draft' then
    raise exception 'posted_invoice_is_immutable_use_reversal';
  end if;
  if new.status not in ('draft','posted') then
    raise exception 'invalid_invoice_status_transition';
  end if;
  return new;
end $$;

create or replace function private.guard_invoice_item_mutation()
returns trigger language plpgsql set search_path = '' as $$
declare v_invoice_id uuid; v_store_id uuid; v_status text;
begin
  if tg_op='DELETE' then v_invoice_id:=old.invoice_id; v_store_id:=old.store_id;
  else v_invoice_id:=new.invoice_id; v_store_id:=new.store_id; end if;
  select i.status into v_status from public.invoices i
   where i.id=v_invoice_id and i.store_id=v_store_id;
  if v_status is distinct from 'draft' then
    raise exception 'posted_invoice_items_are_immutable';
  end if;
  if tg_op='DELETE' then return old; else return new; end if;
end $$;

create or replace function private.reject_ledger_mutation()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'financial_ledger_is_append_only_use_reversal';
end $$;

create or replace function private.guard_check_transition()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op='DELETE' then
    raise exception 'check_record_is_immutable';
  end if;
  if (to_jsonb(new) - 'status' - 'cleared_at' - 'updated_at')
     is distinct from
     (to_jsonb(old) - 'status' - 'cleared_at' - 'updated_at') then
    raise exception 'check_details_are_immutable';
  end if;
  if old.status <> 'pending' or new.status not in ('cleared','bounced','returned','cancelled') then
    raise exception 'invalid_check_status_transition';
  end if;
  if new.status='cleared' and new.cleared_at is null then
    raise exception 'cleared_check_requires_timestamp';
  end if;
  return new;
end $$;

drop trigger if exists guard_invoice_mutation on public.invoices;
create trigger guard_invoice_mutation before insert or update or delete on public.invoices
for each row execute function private.guard_invoice_mutation();

drop trigger if exists guard_invoice_item_mutation on public.invoice_items;
create trigger guard_invoice_item_mutation before insert or update or delete on public.invoice_items
for each row execute function private.guard_invoice_item_mutation();

drop trigger if exists guard_payments_append_only on public.payments;
create trigger guard_payments_append_only before update or delete on public.payments
for each row execute function private.reject_ledger_mutation();

drop trigger if exists guard_payment_allocations_append_only on public.payment_allocations;
create trigger guard_payment_allocations_append_only before update or delete on public.payment_allocations
for each row execute function private.reject_ledger_mutation();

drop trigger if exists guard_stock_movements_append_only on public.stock_movements;
create trigger guard_stock_movements_append_only before update or delete on public.stock_movements
for each row execute function private.reject_ledger_mutation();

drop trigger if exists guard_checks_immutable on public.checks;
create trigger guard_checks_immutable before update or delete on public.checks
for each row execute function private.guard_check_transition();

drop policy if exists invoices_admin_delete on public.invoices;
drop policy if exists invoice_items_admin_delete on public.invoice_items;
drop policy if exists payments_admin_delete on public.payments;
drop policy if exists payment_allocations_admin_delete on public.payment_allocations;
drop policy if exists checks_admin_delete on public.checks;
drop policy if exists stock_movements_admin_delete on public.stock_movements;
