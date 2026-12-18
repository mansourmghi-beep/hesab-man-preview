# Invoice posting bypass audit — 2026-12-18

## Scope and safety

Read-only audit of the isolated Hesab Man staging project `zffbutoezsekpjuofgol` and the work branch. No database writes, migrations, grant changes, or production actions were performed. Daruyar was not accessed.

## Confirmed findings

### 1. The legacy posting RPC remains callable

- `public.post_invoice(uuid)` is executable by `authenticated` and delegates directly to `private.post_invoice_core(uuid)`.
- `private.post_invoice_core(uuid)` is `SECURITY DEFINER`, and the staging ACL grants `EXECUTE` to `authenticated`.
- The `authenticated` role also has `USAGE` on schema `private` and can execute the private core directly.
- The core validates store role, draft status, invoice arithmetic, return constraints, and non-negative aggregate stock. It inserts stock movements and changes invoice status to `posted`, but it does not require a stock-post intent, durable receipt, stock basis, or predecessor validation.

**Consequence:** Adding a guarded inbox handler alone would not protect posting. Both the public RPC and direct private-core execution must be closed or routed through the same guarded implementation.

### 2. Direct invoice status update is another bypass

Read-only privilege checks confirmed:

- `authenticated` has table-level `UPDATE` on `public.invoices`.
- It has `UPDATE` on the `status` and `revision` columns.
- The `invoices_manager_update` RLS policy allows owner/admin/manager roles to update rows.
- `private.guard_invoice_mutation()` prevents changes to already-posted invoices, but for a draft it explicitly allows `new.status` to be either `draft` or `posted`.

Therefore a manager-level authenticated client can potentially update a draft invoice's status directly to `posted` without executing the posting core. That path does not insert the corresponding stock movements or create a stock-post receipt. This can produce a posted invoice whose inventory ledger was never updated.

**Consequence:** The database must enforce that draft-to-posted transitions are possible only inside the guarded posting transaction. RLS alone is insufficient because it authorizes the row update, not the business transition.

### 3. Direct stock-ledger table writes are not currently an authenticated bypass

- `public.stock_movements` has RLS enabled.
- Its table ACL grants `SELECT` to `authenticated`, but not `INSERT` or `UPDATE`.
- Read-only privilege checks confirm authenticated cannot insert or update stock movements.
- The append-only trigger rejects updates and deletes.
- Public RPCs `adjust_stock`, `set_opening_stock`, and `apply_offline_stock_batch` are the intended manual stock paths. Their private cores validate store roles, device ownership where applicable, product locks, idempotency keys, quantities, and costs. However, the current manual stock wire payload has no server-enforced shared device sequence.

This narrows the primary bypasses to invoice posting and invoice status mutation, rather than unrestricted direct ledger insertion.

## Required closure before enabling stock-post intents

1. Change `private.guard_invoice_mutation()` so a draft-to-posted transition requires a transaction-local authorization flag set only by the guarded posting core. Ordinary draft edits must remain supported.
2. Make the guarded posting core validate the stock-post receipt, immutable payload hash, per-device sequence, predecessor receipts, and product stock basis before inserting movements or changing invoice status.
3. Revoke `EXECUTE` on `private.post_invoice_core(uuid)` from `authenticated`. Ensure no other authenticated-callable function can reach an unguarded posting core.
4. Replace or safely harden `public.post_invoice(uuid)`. Do not leave the old signature as an alternate route that can post without a validated receipt.
5. Review the invoice table's broad authenticated UPDATE grant. Prefer column-level grants for draft-editable fields where feasible, while keeping the trigger as the authoritative transition guard. A column-level revoke alone is not sufficient while a table-level UPDATE grant remains.
6. Add database regression tests proving:
   - direct draft `status='posted'` update is rejected;
   - direct execution of the old private core is denied to authenticated;
   - the old public RPC cannot bypass receipt validation;
   - guarded posting creates exactly one receipt and the correct stock movements atomically;
   - all four invoice kinds are covered;
   - failed validation leaves invoice status and stock ledger unchanged.

## Current decision

Do not wire `captureAndSaveStockPostIntent` into `postInvoiceDraft` yet. The local client groundwork remains disabled, and the server enforcement gaps above must be closed in the same reviewed protocol change. No staging schema, function, grant, or data has been changed by this audit.


## Client call-site audit

The work-branch source confirms the app uses one shared posting service:

- `apps/desktop/app.js` calls `core().postInvoiceDraft(...)` at four user-flow locations (lines 799, 1000, 1115, and 1501 in the audited revision).
- `apps/mobile/index.html` calls `core.postInvoiceDraft(...)` at three user-flow locations (lines 1906, 3218, and 3507 in the audited revision).
- `apps/shared/invoice-service.js` contains the shared implementation. When online and the caller has a manager role, it invokes `supabase.rpc('post_invoice', { p_invoice_id })` after sync. Offline it marks the local invoice as locally posted and queues it; it does not yet create/use the stock-post intent.

This means the mobile and Windows UI call paths can be migrated centrally in the shared service, but the server RPC and direct status-update bypasses still have to be closed independently. The current service also retains a legacy remote-draft path, so regression tests must cover both local-entity and remote-only callers.
