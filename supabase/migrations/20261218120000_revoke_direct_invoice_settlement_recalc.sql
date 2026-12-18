-- Settlement recalculation is an internal mutation primitive. It must only
-- run through trusted SECURITY DEFINER payment/check workflows, never directly
-- as an authenticated API operation.
revoke all on function private.recalculate_invoice_settlement(uuid)
  from public, anon, authenticated;
