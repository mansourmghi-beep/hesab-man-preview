CREATE OR REPLACE FUNCTION public.cashflow_expense_status_report(
  p_store_id uuid,
  p_from date,
  p_to date
)
RETURNS TABLE (
  category text,
  settlement_status text,
  expense_count bigint,
  recorded_amount_toman numeric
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
      COALESCE(NULLIF(btrim(e.category), ''), 'uncategorized') AS expense_category,
      e.amount_toman,
      e.payment_id,
      p.id AS linked_payment_id,
      p.is_cleared,
      p.method,
      EXISTS (
        SELECT 1
        FROM public.payments rev
        WHERE rev.store_id = e.store_id
          AND rev.reversal_of_payment_id = e.payment_id
          AND rev.deleted_at IS NULL
      ) AS has_reversal,
      EXISTS (
        SELECT 1
        FROM public.cashflow_ledger l
        WHERE l.store_id = e.store_id
          AND l.payment_id = e.payment_id
      ) AS payment_in_cleared_ledger
    FROM public.store_expenses e
    LEFT JOIN public.payments p
      ON p.store_id = e.store_id AND p.id = e.payment_id
    WHERE e.store_id = p_store_id
      AND e.deleted_at IS NULL
      AND timezone(v_timezone, e.incurred_at)::date BETWEEN p_from AND p_to
  ),
  classified AS (
    SELECT
      expense_category,
      amount_toman,
      CASE
        WHEN payment_id IS NULL THEN 'unlinked'
        WHEN linked_payment_id IS NULL THEN 'linked_payment_unavailable'
        WHEN has_reversal THEN 'reversed'
        WHEN payment_in_cleared_ledger THEN 'cleared'
        WHEN method = 'cheque' AND is_cleared = false THEN 'pending_cheque'
        ELSE 'not_cleared'
      END AS status
    FROM expense_rows
  )
  SELECT
    c.expense_category,
    c.status,
    count(*)::bigint,
    sum(c.amount_toman)::numeric
  FROM classified c
  GROUP BY c.expense_category, c.status
  ORDER BY c.expense_category, c.status;
END;
$$;

REVOKE ALL ON FUNCTION public.cashflow_expense_status_report(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cashflow_expense_status_report(uuid,date,date) TO authenticated;