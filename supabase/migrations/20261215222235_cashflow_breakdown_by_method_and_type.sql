CREATE OR REPLACE FUNCTION public.cashflow_breakdown_report(
  p_store_id uuid,
  p_from date,
  p_to date
)
RETURNS TABLE (
  method text,
  payment_kind text,
  reversed_payment_kind text,
  direction text,
  transaction_count bigint,
  total_amount_toman numeric,
  net_amount_toman numeric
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
  IF p_to - p_from > 3650 THEN
    RAISE EXCEPTION 'date range cannot exceed 10 years';
  END IF;

  SELECT COALESCE(s.timezone, 'UTC')
    INTO v_timezone
  FROM public.stores s
  WHERE s.id = p_store_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'store not found or not accessible';
  END IF;

  RETURN QUERY
  SELECT
    l.method,
    l.payment_kind,
    l.reversed_payment_kind,
    l.direction,
    count(*)::bigint,
    sum(abs(l.signed_amount_toman))::numeric,
    sum(l.signed_amount_toman)::numeric
  FROM public.cashflow_ledger l
  WHERE l.store_id = p_store_id
    AND (l.occurred_at AT TIME ZONE v_timezone)::date >= p_from
    AND (l.occurred_at AT TIME ZONE v_timezone)::date <= p_to
    AND l.direction IN ('inflow', 'outflow')
  GROUP BY l.method, l.payment_kind, l.reversed_payment_kind, l.direction
  ORDER BY l.method, l.payment_kind, l.reversed_payment_kind NULLS FIRST, l.direction;
END;
$$;

REVOKE ALL ON FUNCTION public.cashflow_breakdown_report(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cashflow_breakdown_report(uuid,date,date) TO authenticated;