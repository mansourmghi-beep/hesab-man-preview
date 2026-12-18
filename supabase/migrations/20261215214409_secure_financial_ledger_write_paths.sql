
do $migration$
declare
  v_def text;
begin
  select pg_get_functiondef('public.post_invoice(uuid)'::regprocedure) into v_def;
  v_def := replace(v_def, 'FUNCTION public.post_invoice(', 'FUNCTION private.post_invoice_core(');
  v_def := replace(v_def, 'LANGUAGE plpgsql\n SET search_path TO', 'LANGUAGE plpgsql\n SECURITY DEFINER\n SET search_path TO');
  execute v_def;

  select pg_get_functiondef('public.record_invoice_payment(uuid,text,text,bigint,timestamptz,boolean,text,text)'::regprocedure) into v_def;
  v_def := replace(v_def, 'FUNCTION public.record_invoice_payment(', 'FUNCTION private.record_invoice_payment_core(');
  v_def := replace(v_def, 'LANGUAGE plpgsql\n SET search_path TO', 'LANGUAGE plpgsql\n SECURITY DEFINER\n SET search_path TO');
  execute v_def;
end
$migration$;

create or replace function public.post_invoice(p_invoice_id uuid)
returns jsonb
language sql
security invoker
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
security invoker
set search_path = ''
as $$
  select private.record_invoice_payment_core(
    p_invoice_id,p_kind,p_method,p_amount_toman,p_paid_at,
    p_is_cleared,p_reference_number,p_notes
  );
$$;

grant usage on schema private to authenticated;
revoke all on function private.post_invoice_core(uuid) from public, anon;
revoke all on function private.record_invoice_payment_core(uuid,text,text,bigint,timestamptz,boolean,text,text) from public, anon;
grant execute on function private.post_invoice_core(uuid) to authenticated;
grant execute on function private.record_invoice_payment_core(uuid,text,text,bigint,timestamptz,boolean,text,text) to authenticated;

revoke insert, update, delete on public.payments from authenticated;
revoke insert, update, delete on public.payment_allocations from authenticated;
revoke insert, update, delete on public.stock_movements from authenticated;
