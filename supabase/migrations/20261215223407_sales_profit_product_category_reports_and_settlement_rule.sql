-- Product-level and category-level profit reports.
-- Sales count only when fully settled; returns are included only against settled original sales.
-- Invoice-level discounts are allocated proportionally across line totals.
CREATE OR REPLACE FUNCTION public.sales_profit_by_product_report(
  p_store_id uuid, p_from date, p_to date
)
RETURNS TABLE (
  product_id uuid, product_name text, category_id uuid, category_name text,
  sold_quantity numeric, returned_quantity numeric, net_quantity numeric,
  net_sales_toman numeric, sales_cogs_known_toman numeric,
  returned_cogs_known_toman numeric, net_cogs_known_toman numeric,
  missing_cost_quantity numeric, known_gross_profit_toman numeric,
  gross_profit_toman numeric
)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE v_timezone text;
BEGIN
  IF p_store_id IS NULL OR p_from IS NULL OR p_to IS NULL THEN RAISE EXCEPTION 'store and date range are required'; END IF;
  IF p_from > p_to THEN RAISE EXCEPTION 'start date must not be after end date'; END IF;
  IF p_to-p_from > 3660 THEN RAISE EXCEPTION 'date range cannot exceed 10 years'; END IF;
  SELECT s.timezone INTO v_timezone FROM public.stores s WHERE s.id=p_store_id AND s.deleted_at IS NULL;
  IF v_timezone IS NULL THEN RAISE EXCEPTION 'store not found or access denied'; END IF;
  RETURN QUERY
  WITH sales AS (
    SELECT i.id,i.total_toman FROM public.invoices i
    WHERE i.store_id=p_store_id AND i.invoice_kind='sale' AND i.status='settled'
      AND i.deleted_at IS NULL AND timezone(v_timezone,i.issued_at)::date BETWEEN p_from AND p_to
  ),
  sale_rows AS (
    SELECT ii.product_id,ii.product_name_snapshot,ii.quantity,
      ii.quantity*ii.unit_cost_toman AS cost,
      CASE WHEN ii.unit_cost_toman IS NULL THEN ii.quantity ELSE 0 END AS missing_qty,
      ii.line_total_toman::numeric
        - (greatest(sum(ii.line_total_toman) OVER (PARTITION BY ii.invoice_id)-s.total_toman,0)
           * ii.line_total_toman::numeric
           / nullif(sum(ii.line_total_toman) OVER (PARTITION BY ii.invoice_id),0)) AS revenue
    FROM sales s JOIN public.invoice_items ii
      ON ii.store_id=p_store_id AND ii.invoice_id=s.id AND ii.deleted_at IS NULL
  ),
  sale_costs AS (
    SELECT ii.invoice_id,ii.product_id,
      CASE WHEN bool_or(ii.unit_cost_toman IS NULL) THEN NULL
        ELSE sum(ii.quantity*ii.unit_cost_toman)::numeric/nullif(sum(ii.quantity),0) END AS unit_cost
    FROM public.invoice_items ii JOIN public.invoices si ON si.id=ii.invoice_id AND si.store_id=ii.store_id
    WHERE ii.store_id=p_store_id AND ii.deleted_at IS NULL
      AND si.invoice_kind='sale' AND si.status='settled' AND si.deleted_at IS NULL
    GROUP BY ii.invoice_id,ii.product_id
  ),
  returns AS (
    SELECT r.id,r.original_invoice_id,r.total_toman FROM public.invoices r
    JOIN public.invoices o ON o.id=r.original_invoice_id AND o.store_id=r.store_id
    WHERE r.store_id=p_store_id AND r.invoice_kind='sale_return'
      AND r.status IN ('posted','partially_paid','settled') AND r.deleted_at IS NULL
      AND o.invoice_kind='sale' AND o.status='settled' AND o.deleted_at IS NULL
      AND timezone(v_timezone,r.issued_at)::date BETWEEN p_from AND p_to
  ),
  return_rows AS (
    SELECT ri.product_id,ri.product_name_snapshot,ri.quantity,
      ri.quantity*sc.unit_cost AS cost,
      CASE WHEN sc.unit_cost IS NULL THEN ri.quantity ELSE 0 END AS missing_qty,
      ri.line_total_toman::numeric
        - (greatest(sum(ri.line_total_toman) OVER (PARTITION BY ri.invoice_id)-r.total_toman,0)
           * ri.line_total_toman::numeric
           / nullif(sum(ri.line_total_toman) OVER (PARTITION BY ri.invoice_id),0)) AS revenue
    FROM returns r JOIN public.invoice_items ri
      ON ri.store_id=p_store_id AND ri.invoice_id=r.id AND ri.deleted_at IS NULL
    LEFT JOIN sale_costs sc ON sc.invoice_id=r.original_invoice_id AND sc.product_id=ri.product_id
  ),
  all_rows AS (
    SELECT sr.product_id,sr.product_name_snapshot,sr.quantity AS sold_qty,0::numeric AS returned_qty,
      sr.revenue AS sale_revenue,0::numeric AS return_revenue,
      coalesce(sr.cost,0)::numeric AS sale_cost,0::numeric AS return_cost,sr.missing_qty::numeric
    FROM sale_rows sr
    UNION ALL
    SELECT rr.product_id,rr.product_name_snapshot,0::numeric,rr.quantity::numeric,
      0::numeric,rr.revenue::numeric,0::numeric,coalesce(rr.cost,0)::numeric,rr.missing_qty::numeric
    FROM return_rows rr
  ),
  grouped AS (
    SELECT ar.product_id,max(ar.product_name_snapshot) AS snapshot_name,
      sum(ar.sold_qty)::numeric AS sold_qty,sum(ar.returned_qty)::numeric AS returned_qty,
      sum(ar.sale_revenue)::numeric AS sale_revenue,sum(ar.return_revenue)::numeric AS return_revenue,
      sum(ar.sale_cost)::numeric AS sale_cost,sum(ar.return_cost)::numeric AS return_cost,
      sum(ar.missing_qty)::numeric AS missing_qty
    FROM all_rows ar GROUP BY ar.product_id
  )
  SELECT g.product_id,coalesce(p.name,g.snapshot_name),p.category_id,pc.name,
    g.sold_qty,g.returned_qty,g.sold_qty-g.returned_qty,
    g.sale_revenue-g.return_revenue,g.sale_cost,g.return_cost,g.sale_cost-g.return_cost,
    g.missing_qty,(g.sale_revenue-g.return_revenue)-(g.sale_cost-g.return_cost),
    CASE WHEN g.missing_qty=0 THEN (g.sale_revenue-g.return_revenue)-(g.sale_cost-g.return_cost) ELSE NULL END
  FROM grouped g
  LEFT JOIN public.products p ON p.id=g.product_id AND p.store_id=p_store_id
  LEFT JOIN public.product_categories pc ON pc.id=p.category_id AND pc.store_id=p_store_id
  ORDER BY (g.sale_revenue-g.return_revenue)-(g.sale_cost-g.return_cost) DESC NULLS LAST,coalesce(p.name,g.snapshot_name);
END;
$$;
REVOKE ALL ON FUNCTION public.sales_profit_by_product_report(uuid,date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sales_profit_by_product_report(uuid,date,date) TO authenticated;

CREATE OR REPLACE FUNCTION public.sales_profit_by_category_report(
  p_store_id uuid, p_from date, p_to date
)
RETURNS TABLE (
  category_id uuid, category_name text, product_count bigint,
  sold_quantity numeric, returned_quantity numeric, net_sales_toman numeric,
  net_cogs_known_toman numeric, missing_cost_quantity numeric,
  known_gross_profit_toman numeric, gross_profit_toman numeric
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT r.category_id,coalesce(r.category_name,'بدون دسته‌بندی')::text,
    count(DISTINCT r.product_id)::bigint,
    coalesce(sum(r.sold_quantity),0)::numeric,
    coalesce(sum(r.returned_quantity),0)::numeric,
    coalesce(sum(r.net_sales_toman),0)::numeric,
    coalesce(sum(r.net_cogs_known_toman),0)::numeric,
    coalesce(sum(r.missing_cost_quantity),0)::numeric,
    coalesce(sum(r.known_gross_profit_toman),0)::numeric,
    CASE WHEN coalesce(sum(r.missing_cost_quantity),0)=0
      THEN coalesce(sum(r.known_gross_profit_toman),0)::numeric ELSE NULL::numeric END
  FROM public.sales_profit_by_product_report(p_store_id,p_from,p_to) r
  GROUP BY r.category_id,r.category_name
  ORDER BY CASE WHEN coalesce(sum(r.missing_cost_quantity),0)=0
      THEN coalesce(sum(r.known_gross_profit_toman),0) ELSE NULL END DESC NULLS LAST,
    coalesce(r.category_name,'بدون دسته‌بندی');
$$;
REVOKE ALL ON FUNCTION public.sales_profit_by_category_report(uuid,date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sales_profit_by_category_report(uuid,date,date) TO authenticated;

-- Keep the overall profit report aligned with the settled-sales accounting rule.
CREATE OR REPLACE FUNCTION public.sales_gross_profit_report(
  p_store_id uuid, p_from date, p_to date
)
RETURNS TABLE (
  sales_invoice_count bigint, return_invoice_count bigint,
  sales_total_toman numeric, sales_returns_total_toman numeric,
  net_sales_toman numeric, sales_cogs_known_toman numeric,
  returned_cogs_known_toman numeric, net_cogs_known_toman numeric,
  missing_cost_sale_lines bigint, missing_cost_return_lines bigint,
  missing_cost_quantity numeric, known_gross_profit_toman numeric,
  gross_profit_toman numeric
)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE v_timezone text;
BEGIN
  IF p_store_id IS NULL OR p_from IS NULL OR p_to IS NULL THEN RAISE EXCEPTION 'store and date range are required'; END IF;
  IF p_from>p_to THEN RAISE EXCEPTION 'start date must not be after end date'; END IF;
  IF p_to-p_from>3660 THEN RAISE EXCEPTION 'date range cannot exceed 10 years'; END IF;
  SELECT s.timezone INTO v_timezone FROM public.stores s WHERE s.id=p_store_id AND s.deleted_at IS NULL;
  IF v_timezone IS NULL THEN RAISE EXCEPTION 'store not found or access denied'; END IF;
  RETURN QUERY
  WITH eligible_invoices AS (
    SELECT i.id,i.invoice_kind,i.original_invoice_id,i.total_toman
    FROM public.invoices i
    WHERE i.store_id=p_store_id AND i.deleted_at IS NULL
      AND timezone(v_timezone,i.issued_at)::date BETWEEN p_from AND p_to
      AND ((i.invoice_kind='sale' AND i.status='settled')
        OR (i.invoice_kind='sale_return' AND i.status IN ('posted','partially_paid','settled')
          AND EXISTS (SELECT 1 FROM public.invoices original
            WHERE original.id=i.original_invoice_id AND original.store_id=i.store_id
              AND original.invoice_kind='sale' AND original.status='settled' AND original.deleted_at IS NULL)))
  ),
  sale_cost AS (
    SELECT i.id AS invoice_id,
      sum(ii.quantity*ii.unit_cost_toman) FILTER (WHERE ii.unit_cost_toman IS NOT NULL)::numeric AS known_cogs,
      count(*) FILTER (WHERE ii.unit_cost_toman IS NULL)::bigint AS missing_lines,
      coalesce(sum(ii.quantity) FILTER (WHERE ii.unit_cost_toman IS NULL),0)::numeric AS missing_qty
    FROM eligible_invoices i JOIN public.invoice_items ii
      ON ii.store_id=p_store_id AND ii.invoice_id=i.id AND ii.deleted_at IS NULL
    WHERE i.invoice_kind='sale' GROUP BY i.id
  ),
  original_product_cost AS (
    SELECT ii.invoice_id,ii.product_id,
      CASE WHEN bool_or(ii.unit_cost_toman IS NULL) THEN NULL
        ELSE sum(ii.quantity*ii.unit_cost_toman)::numeric/NULLIF(sum(ii.quantity),0) END AS weighted_unit_cost,
      bool_or(ii.unit_cost_toman IS NULL) AS has_missing_cost
    FROM public.invoice_items ii JOIN public.invoices oi ON oi.id=ii.invoice_id AND oi.store_id=ii.store_id
    WHERE ii.store_id=p_store_id AND ii.deleted_at IS NULL
      AND oi.invoice_kind='sale' AND oi.status='settled' AND oi.deleted_at IS NULL
    GROUP BY ii.invoice_id,ii.product_id
  ),
  return_cost AS (
    SELECT r.id AS invoice_id,
      sum(ri.quantity*opc.weighted_unit_cost) FILTER (WHERE opc.weighted_unit_cost IS NOT NULL)::numeric AS known_cogs_reversed,
      count(*) FILTER (WHERE opc.weighted_unit_cost IS NULL OR opc.has_missing_cost)::bigint AS missing_lines,
      coalesce(sum(ri.quantity) FILTER (WHERE opc.weighted_unit_cost IS NULL OR opc.has_missing_cost),0)::numeric AS missing_qty
    FROM eligible_invoices r JOIN public.invoice_items ri
      ON ri.store_id=p_store_id AND ri.invoice_id=r.id AND ri.deleted_at IS NULL
    LEFT JOIN original_product_cost opc ON opc.invoice_id=r.original_invoice_id AND opc.product_id=ri.product_id
    WHERE r.invoice_kind='sale_return' GROUP BY r.id
  ),
  totals AS (
    SELECT count(*) FILTER (WHERE i.invoice_kind='sale')::bigint AS sales_count,
      count(*) FILTER (WHERE i.invoice_kind='sale_return')::bigint AS returns_count,
      coalesce(sum(i.total_toman) FILTER (WHERE i.invoice_kind='sale'),0)::numeric AS sales_total,
      coalesce(sum(i.total_toman) FILTER (WHERE i.invoice_kind='sale_return'),0)::numeric AS returns_total,
      coalesce(sum(sc.known_cogs),0)::numeric AS sales_cogs,
      coalesce(sum(rc.known_cogs_reversed),0)::numeric AS returns_cogs,
      coalesce(sum(sc.missing_lines),0)::bigint AS missing_sale_lines,
      coalesce(sum(rc.missing_lines),0)::bigint AS missing_return_lines,
      coalesce(sum(sc.missing_qty),0)::numeric+coalesce(sum(rc.missing_qty),0)::numeric AS missing_qty
    FROM eligible_invoices i
    LEFT JOIN sale_cost sc ON sc.invoice_id=i.id AND i.invoice_kind='sale'
    LEFT JOIN return_cost rc ON rc.invoice_id=i.id AND i.invoice_kind='sale_return'
  )
  SELECT t.sales_count,t.returns_count,t.sales_total,t.returns_total,
    t.sales_total-t.returns_total,t.sales_cogs,t.returns_cogs,t.sales_cogs-t.returns_cogs,
    t.missing_sale_lines,t.missing_return_lines,t.missing_qty,
    (t.sales_total-t.returns_total)-(t.sales_cogs-t.returns_cogs),
    CASE WHEN t.missing_qty=0 THEN (t.sales_total-t.returns_total)-(t.sales_cogs-t.returns_cogs) ELSE NULL END
  FROM totals t;
END;
$$;
REVOKE ALL ON FUNCTION public.sales_gross_profit_report(uuid,date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sales_gross_profit_report(uuid,date,date) TO authenticated;