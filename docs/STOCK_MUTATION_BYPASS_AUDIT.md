# Stock mutation and invoice transition bypass audit

Status: source review plus disposable clean-room migration/test verification — no live database or permission changes.
Reviewed branch: `hesab-man-21-offline-foundation`.
Date: 2026-12-19.

## Executive finding

The recent invoice transition capability migration materially improves protection of invoice status changes, and the public invoice RPC migration closes direct authenticated execution of several private financial cores. However, the application is not yet on one server-authoritative stock receipt chain.

The remaining key gap is the set of authenticated manual-stock RPCs. These are currently legitimate public entry points, but they apply stock movements directly rather than registering an ordered receipt with invoice stock-post intents. They must be integrated with the common receipt protocol or retired in a coordinated compatibility release before claiming cross-device stock ordering is server-enforced.

## Entry-point matrix

| Entry point | Current path / protection | Assessment before receipt protocol |
|---|---|---|
| `public.post_invoice(uuid)` | SECURITY DEFINER wrapper calls private posting core; private core EXECUTE revoked from authenticated in the public-RPC hardening migration; invoice status trigger requires a transaction capability | Authenticated posting is routed through a trusted core, but the core does not yet validate the client's stock basis or a server predecessor receipt chain. |
| `private.post_invoice_core(uuid)` | Private SECURITY DEFINER core; no authenticated EXECUTE after hardening | Not directly callable by authenticated role; still the legacy posting implementation to be wrapped by the receipt processor. |
| Direct REST update of invoice status | `private.guard_invoice_mutation()` consumes a transaction-scoped row in `private.invoice_transition_capabilities`; authenticated has no table privileges | Draft-to-posted and posted-state transitions cannot be authorized by a caller-settable GUC alone. Test forged GUC and direct PATCH in the new protocol suite. |
| `public.cancel_unpaid_posted_invoice(uuid,text)` | Public SECURITY DEFINER wrapper calls private cancellation core; private core revoked from authenticated; product locks are acquired in sorted order before stock validation/reversal | Trusted route exists, but cancellation has no receipt/predecessor chain yet. |
| `private.cancel_unpaid_posted_invoice_core(uuid,text)` | Private SECURITY DEFINER core, private EXECUTE revoked from authenticated | Not directly callable by authenticated role. |
| `public.record_invoice_payment(...)` | Public SECURITY DEFINER wrapper calls private payment core; private core EXECUTE revoked from authenticated | Preserve as financial RPC; settlement transition uses trusted transaction capability. Not a stock movement intake path. |
| `public.reverse_invoice_payment(uuid,text)` | Public SECURITY DEFINER wrapper calls private reversal core; private core EXECUTE revoked from authenticated | Preserve as financial RPC; test that reversal cannot alter stock or bypass invoice capability. |
| `private.recalculate_invoice_settlement(uuid)` | Authenticated EXECUTE revoked; invoked internally by trusted payment/check workflows | Internal-only mutation primitive. |
| `private.transition_check_core(...)` | SECURITY DEFINER; used by controlled check transition path | Audit its callers/grants as part of payment/check regression; settlement recalculation is internal. |
| `public.set_opening_stock(...)` | Authenticated public wrapper calls private opening-stock core | **Outstanding stock-chain bypass:** applies a movement without shared device sequence receipt. Must route through common receipt intake or be revoked after compatibility plan. |
| `public.adjust_stock(...)` | Authenticated public wrapper calls private adjustment core | **Outstanding stock-chain bypass:** same issue as opening stock. |
| `public.apply_offline_stock_batch(...)` | Authenticated public wrapper calls private batch core; batch validates actor/device and each command, but processes commands independently | **Outstanding stock-chain bypass:** no shared predecessor chain with invoice intents; replace with receipt intake or disable in coordinated release. |
| `private.set_opening_stock_core(...)`, `private.adjust_stock_core(...)`, `private.apply_offline_stock_batch_core(...)` | Private SECURITY DEFINER cores; direct authenticated EXECUTE revoked | Internal implementation functions; ensure no additional public wrapper or indirect authenticated EXECUTE path is introduced. |
| Sync inbox stock command branch | New migrations persist sequence/basis metadata and exclude `stock_commands` from both the batch processor and single-item core allowlist. The old legacy branch remains in the function body but is unreachable through those processors. | New commands are staged with ordering metadata and deliberately remain queued; they are not yet applied through receipts. Older queued commands are also held pending a compatibility/reconciliation path. |

## Verified protections

1. `20261218113000_guard_invoice_status_transitions_with_transaction_capabilities.sql`
   - Creates private one-use transaction/invoice/purpose capability rows.
   - Patches trusted posting, cancellation and settlement cores to mint the matching capability.
   - Trigger consumes the matching capability and rejects transitions without it.
   - Caller-settable `app.allow_invoice_*` GUC flags are no longer sufficient.
   - Capability table privileges are revoked from public, anon, authenticated and service_role.

2. `20261218120000_revoke_direct_invoice_settlement_recalc.sql`
   - Revokes authenticated access to settlement recalculation.

3. `20261218121500_route_invoice_mutations_through_public_rpcs.sql`
   - Establishes public SECURITY DEFINER wrappers for posting, payment, cancellation and payment reversal.
   - Revokes authenticated EXECUTE on their private financial cores.

4. `20261218133000_serialize_invoice_cancellation_stock_locks.sql`
   - Adds stable-order product row locks before cancellation validates and reverses invoice stock movements.

5. Manual stock RPCs already validate store role and registered device, lock the product row, and use idempotency keys. The batch wrapper rejects malformed command shapes and catches per-command errors. These protections are useful but do not replace a shared receipt/predecessor chain.

## Gaps and implementation requirements

- Common receipt intake must cover all three manual-stock RPC actions and all invoice stock-post/cancel operations.
- The old manual-stock wrappers must not remain an alternate path once receipt processing is enabled.
- The legacy invoice posting core must only be invoked from the guarded receipt processor after predecessor validation.
- Receipt processor must validate every newer same-product stock movement against the declared predecessor chain under product locks.
- All affected products for a multi-product invoice must be locked in stable order before any movement is written.
- The server receipt, movements, invoice status transition and audit result must commit atomically.
- The sync inbox must distinguish deferred predecessor from terminal rejection.
- Do not revoke existing manual-stock functionality until the replacement wrapper is ready and the client has been switched; avoid an outage or loss of queued commands.

## Interim receipt foundation and legacy processor containment — 2026-12-19

The following changes are now present on the work branch:

- `20261219120000_stock_operation_receipt_foundation.sql` creates the private-by-privilege receipt table with per-store device-sequence and command uniqueness, immutable payload identity, and a one-time queued-to-terminal state transition.
- `20261219133000_persist_stock_sequence_and_basis_in_sync_inbox.sql` validates and persists stock sequence/basis metadata at the authenticated sync intake boundary. It accepts legacy rows with both metadata fields null so existing inbox records are not made un-updatable by the new shape constraint.
- `20261219140000_hold_legacy_stock_inbox_processing.sql` prevents queued stock commands from entering the old batch processor.
- `20261219143000_guard_single_item_legacy_stock_processing.sql` removes stock commands from the single-item processor allowlist, closing the second inbox route to the legacy stock batch core.
- `supabase/tests/stock_operation_receipt_schema.sql`, `stock_sync_envelope.sql`, and `stock_sync_legacy_processor_guard.sql` cover receipt immutability, envelope validation, and both legacy processor guards.

### Clean-room CI result

On commit `1a712dc9fecc19d52f4bb2b6bc37ea4da9f9f236`:

- Accounting core tests: **success** (workflow run `50422762566`).
- Supabase migration clean-room replay and its schema/envelope/legacy-guard tests: **success** (workflow run `50422756454`).

These are disposable local database tests only. They do not mean any of these migrations have been applied to the live `hesab-man-test` Supabase project.

### Remaining limits

- The receipt table is still dormant: no intake RPC inserts receipts and no processor validates dependencies or applies their stock mutations.
- The authenticated manual-stock public wrappers (`set_opening_stock`, `adjust_stock`, `apply_offline_stock_batch`) remain active legacy bypasses outside the sync inbox. They must be switched to the receipt protocol in the same coordinated release; they have not been revoked.
- The current inbox hold intentionally trades availability for correctness: stock commands remain queued until the receipt processor and client acknowledgement/reconciliation path exist.
- Do not interpret a green clean-room replay as proof of live catalog grants, live RLS, or real two-device server behavior.

## Required privilege inventory before migration

Run against the disposable staging schema and capture exact results for:
- `pg_proc`: schema, function name, identity arguments, SECURITY DEFINER, owner, ACL/EXECUTE grants;
- `pg_trigger` and `pg_get_triggerdef`: all triggers on invoices, invoice_items, stock_movements, products, payments and checks;
- `pg_class.relrowsecurity` and `pg_policies`: RLS and policies on receipt, invoice, product and stock tables;
- `information_schema.role_routine_grants`: all authenticated/service_role grants on stock or invoice mutation functions.

The source review above is not a substitute for this live catalog inventory. No database changes have been made during this audit.

## Release gate

Do not enable server-authoritative offline stock posting until:
- manual stock and invoice operations share one receipt chain;
- every bypass path in this matrix is routed or denied;
- direct REST and forged-GUC security tests pass;
- two authenticated devices pass concurrency, retry, delayed predecessor and conflict tests;
- payment/check/settlement regressions pass.

PR remains draft and unmerged. Production is out of scope.

## Additional client integration review — 2026-12-19

A follow-up source review traced the client-side invoice and manual-stock paths, not just the SQL RPC graph.

| Client path | Current behavior | Consequence |
|---|---|---|
| `captureAndSaveStockPostIntent(...)` | Allocates a durable device sequence, captures per-product predecessors/basis, and atomically saves a local `stock_post_intents` command plus invoice metadata. | Used by the offline invoice-post path; the command remains local/deferred until the guarded server receipt processor exists. |
| `postInvoiceDraft(...)` while offline | Calls `captureAndSaveStockPostIntent(...)` before returning `queued_offline`; repeated requests reuse the existing intent, while legacy locally-posted invoices without an intent fail closed. | New offline provisional invoice effects now receive durable sequence/basis. |
| `postInvoiceDraft(...)` while online as manager | For a not-yet-locally-posted invoice, syncs and calls `public.post_invoice`; an invoice already provisionally posted offline returns `awaiting_stock_reconciliation` and does not fall through to the legacy RPC. | Online-first posting still uses the legacy invoice stock core and is not yet unified with stock receipts. |
| `supabase-sync.js` | `SUPPORTED_ENTITIES` includes `stock_commands` but not `stock_post_intents`; unknown command entities are retained locally and deferred. | Correctly prevents invoice stock-post intents from reaching a server that has no receipt processor yet. |
| `getProductInventory(...)` | Projects `locallyPosted` invoices and pending manual stock commands together, reading durable invoice/manual sequence and basis metadata. | New offline invoice and manual stock operations share one local sequence; mixed sequenced and legacy provisional operations still fail closed and need an explicit reconciliation path. |

### Required client-side completion

1. **Completed:** wire offline invoice posting to `captureAndSaveStockPostIntent(...)`; browser integration coverage now exercises two invoice intents around a manual stock command and verifies predecessor ordering.
2. Keep `stock_post_intents` deferred until the server receipt intake and processor can validate them; do not simply add them to the sync allowlist before server support exists.
3. Route online invoice posting through the same receipt protocol before replacing the existing `post_invoice` behavior.
4. Add integration tests covering offline invoice -> manual adjustment -> second invoice ordering, duplicate retries, a server movement newer than the captured basis, and mixed legacy/new pending commands.
5. Provide an explicit reconciliation/migration path for older provisional invoices that were marked locally posted without a stock sequence/basis; current behavior intentionally fails closed rather than inventing their order.

This is an additional release blocker: passing the current local browser sequence tests does not prove that the full user-facing invoice-post flow is connected to that sequence protocol.


## Follow-up verification — 2026-12-19, commit 308e1aa

The latest clean-room run adds a behavioral check, not only a function-definition assertion:

- A valid new stock command is staged with its device sequence and product basis.
- Calling the public batch inbox processor returns zero processed rows for that store while the stock command remains queued.
- The test verifies no stock movement was created by the legacy batch processor.
- The separate single-item allowlist guard remains in place, so neither inbox processing route can reach the old stock batch core for stock commands.
- The CI workflow also replays all migrations on an empty disposable local Supabase database and runs receipt schema, stock envelope, legacy processor guard, invoice transition, and authenticated PostgREST invoice mutation tests.

Latest commit `308e1aa113e795a1c2a50f8b738aa19536c0b7ed`:
- Accounting core tests: **success**, workflow run `50426755962`.
- Supabase migration clean-room replay: **success**, workflow run `50426752089`.

This verifies that the inbox hold works in the disposable test database. It does **not** close the separate direct-RPC bypasses: authenticated `public.set_opening_stock`, `public.adjust_stock`, and `public.apply_offline_stock_batch` still invoke legacy cores. Do not revoke them until a replacement receipt-backed RPC and client compatibility path are ready. Online invoice posting also still uses the legacy `public.post_invoice` route. The receipt table remains unused by a live intake/processing path.

No live Supabase migration, grant, schema, or data change was performed. PR #1 remains draft and unmerged.
