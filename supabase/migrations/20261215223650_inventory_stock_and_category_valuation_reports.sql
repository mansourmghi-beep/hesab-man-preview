
CREATE OR REPLACE FUNCTION public.inventory_stock_report(p_store_id uuid)
RETURNS TABLE (
  product_id uuid,
  product_name text,
  sku text,
  barcode text,
  category_id uuid,
  category_name text,
  unit_name text,
  is_active boolean,
  stock_quantity numeric,
  inventory_value_toman numeric,
  missing_cost_movement_count bigint,
  inbound_quantity numeric,
  outbound_quantity numeric,
  last_movement_at timestamptz,
  valuation_status text
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
  WITH movement_totals AS (
    SELECT
      sm.store_id,
      sm.product_id,
      SUM(sm.quantity_delta)::numeric AS stock_quantity,
      SUM(sm.quantity_delta * sm.unit_cost_toman)::numeric AS signed_stock_value,
      COUNT(*) FILTER (WHERE sm.unit_cost_toman IS NULL)::bigint AS missing_cost_count,
      SUM(sm.quantity_delta) FILTER (WHERE sm.quantity_delta > 0)::numeric AS inbound_quantity,
      -SUM(sm.quantity_delta) FILTER (WHERE sm.quantity_delta < 0)::numeric AS outbound_quantity,
      MAX(sm.occurred_at) AS last_movement_at
    FROM public.stock_movements sm
    WHERE sm.store_id = p_store_id
      AND sm.deleted_at IS NULL
    GROUP BY sm.store_id, sm.product_id
  )
  SELECT
    p.id,
    p.name,
    p.sku,
    p.barcode,
    p.category_id,
    pc.name,
    p.unit_name,
    p.is_active,
    COALESCE(mt.stock_quantity, 0)::numeric,
    CASE
      WHEN COALESCE(mt.stock_quantity, 0) = 0 THEN 0::numeric
      WHEN COALESCE(mt.stock_quantity, 0) < 0 THEN NULL::numeric
      WHEN COALESCE(mt.missing_cost_count, 0) > 0 THEN NULL::numeric
      ELSE mt.signed_stock_value
    END,
    COALESCE(mt.missing_cost_count, 0)::bigint,
    COALESCE(mt.inbound_quantity, 0)::numeric,
    COALESCE(mt.outbound_quantity, 0)::numeric,
    mt.last_movement_at,
    CASE
      WHEN COALESCE(mt.stock_quantity, 0) < 0 THEN 'negative_stock'
      WHEN COALESCE(mt.stock_quantity, 0) = 0 THEN 'zero_stock'
      WHEN COALESCE(mt.missing_cost_count, 0) > 0 THEN 'missing_cost'
      ELSE 'valued'
    END
  FROM public.products p
  LEFT JOIN public.product_categories pc
    ON pc.store_id = p.store_id AND pc.id = p.category_id
       AND pc.deleted_at IS NULL
  LEFT JOIN movement_totals mt
    ON mt.store_id = p.store_id AND mt.product_id = p.id
  WHERE p.store_id = p_store_id
    AND p.deleted_at IS NULL
  ORDER BY p.name, p.id;
$function$;

CREATE OR REPLACE FUNCTION public.inventory_category_report(p_store_id uuid)
RETURNS TABLE (
  category_id uuid,
  category_name text,
  product_count bigint,
  positive_stock_product_count bigint,
  zero_stock_product_count bigint,
  negative_stock_product_count bigint,
  products_missing_cost_count bigint,
  inventory_value_toman numeric
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
  WITH product_rows AS (
    SELECT *
    FROM public.inventory_stock_report(p_store_id)
  ),
  grouped AS (
    SELECT
      pr.category_id,
      COALESCE(pr.category_name, 'بدون دسته‌بندی') AS category_name,
      COUNT(*)::bigint AS product_count,
      COUNT(*) FILTER (WHERE pr.stock_quantity > 0)::bigint AS positive_count,
      COUNT(*) FILTER (WHERE pr.stock_quantity = 0)::bigint AS zero_count,
      COUNT(*) FILTER (WHERE pr.stock_quantity < 0)::bigint AS negative_count,
      COUNT(*) FILTER (
        WHERE pr.stock_quantity <> 0 AND pr.inventory_value_toman IS NULL
      )::bigint AS missing_count,
      SUM(pr.inventory_value_toman) AS known_value
    FROM product_rows pr
    GROUP BY pr.category_id, COALESCE(pr.category_name, 'بدون دسته‌بندی')
  )
  SELECT
    g.category_id,
    g.category_name,
    g.product_count,
    g.positive_count,
    g.zero_count,
    g.negative_count,
    g.missing_count,
    CASE WHEN g.missing_count > 0 THEN NULL::numeric
         ELSE COALESCE(g.known_value, 0)::numeric
    END
  FROM grouped g
  ORDER BY g.category_name, g.category_id;
$function$;

REVOKE ALL ON FUNCTION public.inventory_stock_report(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.inventory_category_report(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_stock_report(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_category_report(uuid) TO authenticated;
