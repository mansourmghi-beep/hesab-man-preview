-- Structural regression guard for invoice posting's product lock order.
-- This verifies the installed function after the full migration chain is replayed.
-- It is not a two-session concurrency test of the future stock receipt processor.
do $$
declare
  v_def text;
  v_lock_pos integer;
  v_validation_pos integer;
  v_insert_pos integer;
begin
  select lower(regexp_replace(
    pg_get_functiondef('private.post_invoice_core(uuid)'::regprocedure),
    '\s+', ' ', 'g'
  )) into v_def;

  if v_def is null then
    raise exception 'invoice_post_core_definition_missing';
  end if;

  -- The complete lock pass must explicitly target product rows and use the
  -- product UUID order, not invoice-item identity or arrival order.
  if position('select p.id from public.products p' in v_def)=0
     or position('for update of p' in v_def)=0
     or position('order by p.id for update of p' in v_def)=0 then
    raise exception 'invoice_post_core_missing_sorted_product_lock_pass';
  end if;

  v_lock_pos := position('order by p.id for update of p' in v_def);
  v_validation_pos := position('if coalesce((' in v_def);
  v_insert_pos := position('insert into public.stock_movements' in v_def);

  if v_validation_pos=0 then
    raise exception 'invoice_post_core_stock_validation_marker_missing';
  end if;
  if v_insert_pos=0 then
    raise exception 'invoice_post_core_stock_insert_marker_missing';
  end if;
  if not (v_lock_pos < v_validation_pos and v_validation_pos < v_insert_pos) then
    raise exception 'invoice_post_core_lock_validation_insert_order_invalid';
  end if;

  -- The sorted lock query must cover invoice items as a set, rather than only
  -- rows selected conditionally for negative stock deltas.
  if position('from public.invoice_items' in v_def)=0
     or position('group by product_id' in v_def)=0 then
    raise exception 'invoice_post_core_lock_pass_not_invoice_wide';
  end if;
end;
$$;
