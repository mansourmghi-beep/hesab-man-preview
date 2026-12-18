-- Serialize invoice cancellation with every other stock mutation path.
-- Posting, opening stock and manual adjustments all lock product rows. Without
-- the same locks here, a concurrent sale/adjustment can pass its stock check
-- while cancellation is reversing the same invoice movements.
do $migration$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  v_def := pg_get_functiondef(
    'private.cancel_unpaid_posted_invoice_core(uuid,text)'::regprocedure
  );

  v_old := $old$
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

  for v_movement in
    select sm.product_id, sum(sm.quantity_delta) as original_delta,
           case when abs(sum(sm.quantity_delta))>0 then
             round(sum(coalesce(sm.cost_amount_toman,
               case when sm.unit_cost_toman is null then null
                    else round(abs(sm.quantity_delta)*sm.unit_cost_toman)::bigint end))
               / abs(sum(sm.quantity_delta)))::bigint
             else min(sm.unit_cost_toman) end as unit_cost,
           sum(coalesce(sm.cost_amount_toman,
             case when sm.unit_cost_toman is null then null
                  else round(abs(sm.quantity_delta)*sm.unit_cost_toman)::bigint end)) as original_cost_amount
    from public.stock_movements sm
    where sm.store_id=v_invoice.store_id
      and sm.source_type='invoice' and sm.source_id=p_invoice_id
      and sm.deleted_at is null
    group by sm.product_id
    order by sm.product_id
  loop
    select coalesce(sum(quantity_delta),0)
      into v_stock
    from public.stock_movements
    where store_id=v_invoice.store_id and product_id=v_movement.product_id
      and deleted_at is null;
    if v_stock - v_movement.original_delta < 0 then
      raise exception 'cancellation_would_make_negative_stock_for_product %',v_movement.product_id;
    end if;
  end loop;
$old$;

  v_new := $new$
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

  for v_movement in
    select sm.product_id, sum(sm.quantity_delta) as original_delta,
           min(sm.unit_cost_toman) as unit_cost
    from public.stock_movements sm
    where sm.store_id=v_invoice.store_id
      and sm.source_type='invoice' and sm.source_id=p_invoice_id
      and sm.deleted_at is null
    group by sm.product_id
    order by sm.product_id
  loop
    select coalesce(sum(quantity_delta),0)
      into v_stock
    from public.stock_movements
    where store_id=v_invoice.store_id and product_id=v_movement.product_id
      and deleted_at is null;
    if v_stock - v_movement.original_delta < 0 then
      raise exception 'cancellation_would_make_negative_stock_for_product %',v_movement.product_id;
    end if;
  end loop;
$new$;

  if position(v_old in v_def)=0
     or length(v_def)-length(replace(v_def,v_old,'')) <> length(v_old) then
    raise exception 'invoice_cancellation_stock_check_patch_marker_missing_or_ambiguous';
  end if;

  execute replace(v_def,v_old,v_new);
end;
$migration$;
