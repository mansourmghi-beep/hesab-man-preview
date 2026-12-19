-- Serialize invoice cancellation with every other stock mutation path.
-- Insert the product locks before the first stock validation loop. Avoid
-- matching a formatted PL/pgSQL source block: pg_get_functiondef formatting
-- is not a stable patch interface across PostgreSQL versions.
do $migration$
declare
  v_def text;
  v_lock text;
  v_patched text;
  v_marker text := 'for v_movement in';
begin
  v_def := pg_get_functiondef(
    'private.cancel_unpaid_posted_invoice_core(uuid,text)'::regprocedure
  );

  -- The function has two movement loops (validation, then reversal). Require
  -- that exact structure and insert locks before the first one only.
  if length(v_def)-length(replace(v_def,v_marker,'')) <> 2*length(v_marker) then
    raise exception 'invoice_cancellation_expected_two_movement_loops';
  end if;

  v_lock := $lock$
  -- Match the stable product lock order used by invoice posting and manual
  -- stock mutation cores. Hold these locks through validation and reversal.
  for v_movement in
    select distinct sm.product_id
    from public.stock_movements sm
    where sm.store_id=v_invoice.store_id
      and sm.source_type='invoice' and sm.source_id=p_invoice_id
      and sm.deleted_at is null
    order by sm.product_id
  loop
    perform 1
    from public.products p
    where p.store_id=v_invoice.store_id and p.id=v_movement.product_id
    for update;
  end loop;

$lock$;

  v_patched := regexp_replace(v_def, v_marker, v_lock || v_marker, '');
  if v_patched = v_def then
    raise exception 'invoice_cancellation_lock_insertion_failed';
  end if;

  execute v_patched;
end;
$migration$;
