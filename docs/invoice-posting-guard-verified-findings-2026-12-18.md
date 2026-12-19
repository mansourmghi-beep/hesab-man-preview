# Invoice posting guard: verified staging findings (2026-12-18)

This is a read-only follow-up audit after the canonical migration history passed a clean-room replay.

## Verified on Hesab Man 21 staging

Project: `hesab-man-test` (`zffbutoezsekpjuofgol`).

1. `authenticated` has table privileges on `public.invoices`, including `UPDATE`.
2. RLS policy `invoices_manager_update` permits `owner/admin/manager` members to update invoice rows.
3. The `guard_invoice_mutation` trigger is installed as a BEFORE INSERT OR DELETE OR UPDATE trigger on `public.invoices`.
4. When the old row is a draft, the trigger accepts `new.status in ('draft','posted')`. That branch does not require a protected transaction capability or another server-only posting marker.
5. The public `post_invoice(uuid)` wrapper is SECURITY INVOKER and delegates to `private.post_invoice_core(uuid)`, which is SECURITY DEFINER and owned by `postgres`.
6. The current cancellation and settlement trigger exceptions check custom transaction-local GUCs (`app.allow_invoice_cancel` and `app.allow_invoice_settlement`). The corresponding private mutation cores are SECURITY DEFINER and owned by `postgres`.

## Security conclusion

**Confirmed design bypass:** an authenticated manager has an RLS-authorized UPDATE path to invoice rows, and the trigger's draft-to-posted transition does not itself prove that the canonical posting core created stock movements. This means a direct status update can potentially mark a draft invoice posted without executing the canonical stock-ledger operation. A live write exploit was not attempted on staging; this conclusion is based on the verified grants, policy, and trigger definition.

**Not yet confirmed:** whether an ordinary PostgREST caller can set either custom GUC through any currently exposed RPC path. Do not describe the cancellation/settlement GUC checks as a demonstrated API exploit until that path is tested against a disposable local stack.

## Required remediation before enabling stock-basis posting

- Make the database trigger reject draft-to-posted status changes unless a narrowly scoped, server-minted transaction capability exists for the exact invoice and operation.
- Mint and consume that capability only inside the trusted SECURITY DEFINER posting core, in the same transaction that writes stock movements and changes invoice status.
- Apply equivalent protected capabilities to cancellation and settlement, rather than trusting caller-settable GUCs.
- Keep ordinary draft editing available under the existing RLS rules.
- Add negative tests for direct authenticated table UPDATE, forged GUC values, old private-core entry points, and status changes that omit stock movements.
- Add positive tests for all four invoice kinds, legitimate payment/settlement, cancellation with reversal movements, and idempotent retries.
- Revoke obsolete callable paths only after all application callers have moved to the guarded core and the replacement has passed the clean-room suite.

## Safety boundary

No SQL was applied to the staging database during this audit. No production project, production data, or Daruyar resource was accessed or changed. The clean-room replay ran against a disposable local Supabase stack only.
