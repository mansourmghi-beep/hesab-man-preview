CREATE OR REPLACE FUNCTION public.expense_category_period_report(
  p_store_id uuid,
  p_from date,
  p_to date
)
RETURNS TABLE (
  category text,
  expense_count bigint,
  recorded_expenses_toman numeric,
  expenses_linked_to_cleared_payment_toman numeric,
  expenses_without_cleared_payment_toman numeric,
  cleared_linked_cash_out_toman numeric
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
  WITH expense_rows AS (
    SELECT
      COALESCE(NULLIF(btrim(e.category), ''), 'بدون دسته‌بندی')::text AS expense_category,
      e.amount_toman::numeric AS expense_amount,
      e.payment_id,
      EXISTS (
        SELECT 1
        FROM public.cashflow_ledger l
        WHERE l.payment_id = e.payment_id
          AND l.store_id = e.store_id
          AND l.direction = 'outflow'
      ) AS has_cleared_outflow,
      COALESCE((
        SELECT sum(abs(l.signed_amount_toman))
        FROM public.cashflow_ledger l
        WHERE l.payment_id = e.payment_id
          AND l.store_id = e.store_id
          AND l.direction = 'outflow'
      ), 0)::numeric AS linked_cash_out
    FROM public.store_expenses e
    WHERE e.store_id = p_store_id
      AND e.deleted_at IS NULL
      AND timezone(v_timezone, e.incurred_at)::date BETWEEN p_from AND p_to
  )
  SELECT
    er.expense_category,
    count(*)::bigint,
    sum(er.expense_amount)::numeric,
    COALESCE(sum(er.expense_amount) FILTER (WHERE er.has_cleared_outflow), 0)::numeric,
    COALESCE(sum(er.expense_amount) FILTER (WHERE NOT er.has_cleared_outflow), 0)::numeric,
    sum(er.linked_cash_out)::numeric
  FROM expense_rows er
  GROUP BY er.expense_category
  ORDER BY er.expense_category;
END;
$$;

REVOKE ALL ON FUNCTION public.expense_category_period_report(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expense_category_period_report(uuid,date,date) TO authenticated;