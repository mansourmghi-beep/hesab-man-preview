CREATE OR REPLACE FUNCTION public.sales_gross_profit_report(
  p_store_id uuid,
  p_from date,
  p_to date
)
RETURNS TABLE (
  sales_invoice_count bigint,
  return_invoice_count bigint,
  sales_total_toman numeric,
  sales_returns_total_toman numeric,
  net_sales_toman numeric,
  sales_cogs_known_toman numeric,
  returned_cogs_known_toman numeric,
  net_cogs_known_toman numeric,
  missing_cost_sale_lines bigint,
  missing_cost_return_lines bigint,
  missing_cost_quantity numeric,
  known_gross_profit_toman numeric,
  gross_profit_toman numeric
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_timezone text;
BEGIN
  IF p_store_id IS NULL OR p_from IS NULL OR p_to IS NULL THEN
    RAISE EXCEPTION 'store and date range are required';
  END IF;
  IF p_from > p_to THEN
    RAISE EXCEPTION 'start date must not be after end date';
  END IF;
  IF p_to - p_from > 3660 THEN
    RAISE EXCEPTION 'date range cannot exceed 10 years';
  END IF;

  SELECT s.timezone INTO v_timezone
  FROM public.stores s
  WHERE s.id = p_store_id AND s.deleted_at IS NULL;

  IF v_timezone IS NULL THEN
    RAISE EXCEPTION 'store not found or access denied';
  END IF;

  RETURN QUERY
  WITH eligible_invoices AS (
    SELECT i.id, i.invoice_kind, i.original_invoice_id, i.total_toman, i.issued_at
    FROM public.invoices i
    WHERE i.store_id = p_store_id
      AND i.deleted_at IS NULL
      AND i.status IN ('posted','partially_paid','settled')
      AND i.invoice_kind IN ('sale','sale_return')
      AND timezone(v_timezone, i.issued_at)::date BETWEEN p_from AND p_to
  ),
  sale_cost AS (
    SELECT
      i.id AS invoice_id,
      sum(ii.quantity * ii.unit_cost_toman) FILTER (WHERE ii.unit_cost_toman IS NOT NULL)::numeric AS known_cogs,
      count(*) FILTER (WHERE ii.unit_cost_toman IS NULL)::bigint AS missing_lines,
      coalesce(sum(ii.quantity) FILTER (WHERE ii.unit_cost_toman IS NULL),0)::numeric AS missing_qty
    FROM eligible_invoices i
    JOIN public.invoice_items ii
      ON ii.store_id=p_store_id AND ii.invoice_id=i.id AND ii.deleted_at IS NULL
    WHERE i.invoice_kind='sale'
    GROUP BY i.id
  ),
  original_product_cost AS (
    SELECT
      ii.invoice_id,
      ii.product_id,
      CASE
        WHEN bool_or(ii.unit_cost_toman IS NULL) THEN NULL
        ELSE sum(ii.quantity * ii.unit_cost_toman)::numeric / NULLIF(sum(ii.quantity),0)
      END AS weighted_unit_cost,
      bool_or(ii.unit_cost_toman IS NULL) AS has_missing_cost
    FROM public.invoice_items ii
    JOIN public.invoices oi
      ON oi.id=ii.invoice_id AND oi.store_id=ii.store_id
    WHERE ii.store_id=p_store_id
      AND ii.deleted_at IS NULL
      AND oi.invoice_kind='sale'
      AND oi.status IN ('posted','partially_paid','settled')
      AND oi.deleted_at IS NULL
    GROUP BY ii.invoice_id, ii.product_id
  ),
  return_cost AS (
    SELECT
      r.id AS invoice_id,
      sum(ri.quantity * opc.weighted_unit_cost) FILTER (
        WHERE opc.weighted_unit_cost IS NOT NULL
      )::numeric AS known_cogs_reversed,
      count(*) FILTER (
        WHERE opc.weighted_unit_cost IS NULL OR opc.has_missing_cost
      )::bigint AS missing_lines,
      coalesce(sum(ri.quantity) FILTER (
        WHERE opc.weighted_unit_cost IS NULL OR opc.has_missing_cost
      ),0)::numeric AS missing_qty
    FROM eligible_invoices r
    JOIN public.invoice_items ri
      ON ri.store_id=p_store_id AND ri.invoice_id=r.id AND ri.deleted_at IS NULL
    LEFT JOIN original_product_cost opc
      ON opc.invoice_id=r.original_invoice_id AND opc.product_id=ri.product_id
    WHERE r.invoice_kind='sale_return'
    GROUP BY r.id
  ),
  totals AS (
    SELECT
      count(*) FILTER (WHERE i.invoice_kind='sale')::bigint AS sales_count,
      count(*) FILTER (WHERE i.invoice_kind='sale_return')::bigint AS returns_count,
      coalesce(sum(i.total_toman) FILTER (WHERE i.invoice_kind='sale'),0)::numeric AS sales_total,
      coalesce(sum(i.total_toman) FILTER (WHERE i.invoice_kind='sale_return'),0)::numeric AS returns_total,
      coalesce(sum(sc.known_cogs),0)::numeric AS sales_cogs,
      coalesce(sum(rc.known_cogs_reversed),0)::numeric AS returns_cogs,
      coalesce(sum(sc.missing_lines),0)::bigint AS missing_sale_lines,
      coalesce(sum(rc.missing_lines),0)::bigint AS missing_return_lines,
      coalesce(sum(sc.missing_qty),0)::numeric + coalesce(sum(rc.missing_qty),0)::numeric AS missing_qty
    FROM eligible_invoices i
    LEFT JOIN sale_cost sc ON sc.invoice_id=i.id AND i.invoice_kind='sale'
    LEFT JOIN return_cost rc ON rc.invoice_id=i.id AND i.invoice_kind='sale_return'
  )
  SELECT
    t.sales_count,
    t.returns_count,
    t.sales_total,
    t.returns_total,
    t.sales_total-t.returns_total,
    t.sales_cogs,
    t.returns_cogs,
    t.sales_cogs-t.returns_cogs,
    t.missing_sale_lines,
    t.missing_return_lines,
    t.missing_qty,
    (t.sales_total-t.returns_total)-(t.sales_cogs-t.returns_cogs),
    CASE WHEN t.missing_qty=0
      THEN (t.sales_total-t.returns_total)-(t.sales_cogs-t.returns_cogs)
      ELSE NULL
    END
  FROM totals t;
END;
$$;

REVOKE ALL ON FUNCTION public.sales_gross_profit_report(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sales_gross_profit_report(uuid,date,date) TO authenticated;