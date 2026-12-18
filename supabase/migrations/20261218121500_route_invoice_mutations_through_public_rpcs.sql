-- Keep financial SECURITY DEFINER cores private. Public RPC wrappers are the
-- only authenticated entry points; each core performs its own store-role checks.
-- Wrappers run as their owner so they can invoke the private cores after revocation.

create or replace function public.post_invoice(p_invoice_id uuid)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.post_invoice_core(p_invoice_id);
$$;

create or replace function public.record_invoice_payment(
  p_invoice_id uuid,
  p_kind text,
  p_method text,
  p_amount_toman bigint,
  p_paid_at timestamptz default now(),
  p_is_cleared boolean default true,
  p_reference_number text default null,
  p_notes text default null
)
returns uuid
language sql
security definer
set search_path = ''
as $$
  select private.record_invoice_payment_core(
    p_invoice_id,p_kind,p_method,p_amount_toman,p_paid_at,
    p_is_cleared,p_reference_number,p_notes
  );
$$;

create or replace function public.cancel_unpaid_posted_invoice(
  p_invoice_id uuid,
  p_reason text default null
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.cancel_unpaid_posted_invoice_core(p_invoice_id,p_reason);
$$;

create or replace function public.reverse_invoice_payment(
  p_payment_id uuid,
  p_reason text default null
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.reverse_invoice_payment_core(p_payment_id,p_reason);
$$;

revoke all on function private.post_invoice_core(uuid)
  from public, anon, authenticated;
revoke all on function private.record_invoice_payment_core(uuid,text,text,bigint,timestamptz,boolean,text,text)
  from public, anon, authenticated;
revoke all on function private.cancel_unpaid_posted_invoice_core(uuid,text)
  from public, anon, authenticated;
revoke all on function private.reverse_invoice_payment_core(uuid,text)
  from public, anon, authenticated;
revoke all on function private.recalculate_invoice_settlement(uuid)
  from public, anon, authenticated;

-- Public RPCs remain the supported authenticated API.
grant execute on function public.post_invoice(uuid) to authenticated;
grant execute on function public.record_invoice_payment(uuid,text,text,bigint,timestamptz,boolean,text,text) to authenticated;
grant execute on function public.cancel_unpaid_posted_invoice(uuid,text) to authenticated;
grant execute on function public.reverse_invoice_payment(uuid,text) to authenticated;
