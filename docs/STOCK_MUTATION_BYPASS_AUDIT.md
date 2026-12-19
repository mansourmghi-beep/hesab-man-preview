# Stock mutation and invoice transition bypass audit

Status: source review plus disposable clean-room migration/test verification — no live database or permission changes.
Reviewed branch: `hesab-man-21-offline-foundation`.
Date: 2026-12-19.

## Executive finding

The invoice transition capability migration materially improves protection of invoice status changes, and the public invoice RPC migration closes direct authenticated execution of several private financial cores. The application is not yet on one server-authoritative stock receipt chain.

The receipt table exists but is not connected to an intake or processor. Stock inbox commands are deliberately held. Online-first invoice posting still uses the legacy invoice RPC, and older manual-stock RPCs have not been replaced by receipt-backed intake.

**Important source-vs-live distinction:** in the current branch migration chain, the three public manual-stock wrappers are declared `SECURITY INVOKER`, while their private implementation cores are revoked from `authenticated`. Therefore the public wrapper EXECUTE grant alone does not grant access to its private core: an authenticated invocation is expected to fail with a permission error, not mutate stock. This is a fail-closed compatibility gap, not a working bypass, in the clean-room branch schema. The live staging catalog inspected earlier had the private-core grants still present because the four invoice hardening migrations had not been applied there; live staging must therefore be treated separately and not assumed to have branch protections.

## Entry-point matrix

| Entry point | Current path / protection | Assessment |
|---|---|---|
| `public.post_invoice(uuid)` | SECURITY DEFINER wrapper calls private posting core; private core EXECUTE revoked from authenticated; invoice status trigger requires a transaction capability | Trusted route, but no client stock-basis or server predecessor receipt validation. |
| `private.post_invoice_core(uuid)` | Private SECURITY DEFINER core; no authenticated EXECUTE after hardening | Not directly callable by authenticated role; legacy implementation must only be invoked inside guarded receipt processing. |
| Direct REST update of invoice status | Transaction-scoped row in `private.invoice_transition_capabilities`; authenticated has no table privileges | Draft-to-posted and posted-state transitions cannot be authorized by caller-settable GUC alone. |
| `public.cancel_unpaid_posted_invoice(uuid,text)` | Public SECURITY DEFINER wrapper calls private cancellation core; private core revoked; product locks acquired in sorted order | Trusted route, but no receipt/predecessor chain. |
| `private.cancel_unpaid_posted_invoice_core(uuid,text)` | Private SECURITY DEFINER core, authenticated EXECUTE revoked | Not directly callable by authenticated role. |
| `public.record_invoice_payment(...)` / `public.reverse_invoice_payment(uuid,text)` | Public SECURITY DEFINER wrappers call private payment cores | Preserve as financial RPCs; settlement uses trusted transaction capability. Not stock intake paths. |
| `private.recalculate_invoice_settlement(uuid)` | Authenticated EXECUTE revoked; invoked internally by trusted payment/check workflows | Internal-only mutation primitive. |
| `private.transition_check_core(...)` | SECURITY DEFINER; controlled check transition path | Audit callers/grants as part of payment/check regression. |
| `public.set_opening_stock(...)` | Public wrapper is SECURITY INVOKER; calls `private.set_opening_stock_core(...)`; wrapper is granted to authenticated but private core EXECUTE is revoked | In the current branch clean-room schema, authenticated calls fail closed at the private-core permission boundary. Not a functioning receipt-backed API; restore compatibility only through receipt intake. Live staging previously showed the private core still executable, so its legacy path remains a live risk until migrations are approved/applied. |
| `public.adjust_stock(...)` | SECURITY INVOKER wrapper calls revoked `private.adjust_stock_core(...)` | Same branch fail-closed behavior and live staging caveat as opening stock. |
| `public.apply_offline_stock_batch(...)` | SECURITY INVOKER wrapper calls revoked `private.apply_offline_stock_batch_core(...)` | Same branch fail-closed behavior and live staging caveat. |
| Private manual stock cores | SECURITY DEFINER implementations; direct authenticated EXECUTE revoked | Internal implementation functions; no authenticated direct route in branch schema. |
| Sync inbox stock command branch | Sequence/basis metadata is persisted; both batch and single-item legacy processors exclude stock commands | Commands remain queued and are not applied through receipts. Legacy queued rows also remain held pending reconciliation. |

## Verified protections

1. `20261218113000_guard_invoice_status_transitions_with_transaction_capabilities.sql`: creates private one-use transaction/invoice/purpose capability rows; trusted posting, cancellation and settlement cores mint matching capabilities; trigger consumes them; old caller-settable `app.allow_invoice_*` GUC flags are insufficient.
2. `20261218120000_revoke_direct_invoice_settlement_recalc.sql`: revokes authenticated access to settlement recalculation.
3. `20261218121500_route_invoice_mutations_through_public_rpcs.sql`: establishes public SECURITY DEFINER wrappers for posting, payment, cancellation and payment reversal; revokes authenticated EXECUTE on their private financial cores.
4. `20261218133000_serialize_invoice_cancellation_stock_locks.sql`: adds stable-order product row locks before cancellation validates and reverses invoice stock movements.
5. Manual stock cores validate store role/device, lock product rows and use idempotency keys. Those controls do not establish a shared receipt/predecessor chain.

## Posting/cancellation product-lock order — source-audit correction, 2026-12-19

The earlier version of this audit incorrectly reported that invoice posting locked products one at a time in invoice-item ID order. That conclusion was based on the older `20261215211635_atomic_invoice_posting_payments_and_numbering.sql` function body and did not account for the later replacement in `20261215211819_atomic_invoice_posting_and_payment_safety.sql`.

The later posting implementation already does the required serialization:

- Before stock validation or stock movement insertion, it selects every distinct product referenced by the invoice.
- It locks those product rows in ascending `p.id` order (`order by p.id for update of p`).
- The lock pass is independent of the stock delta sign, so purchase / sale-return (positive) and sale / purchase-return (negative) lines are covered by the same lock set.
- Stock validation then aggregates quantities by product, and movement insertion happens only after that validation pass.
- The later transaction-capability migration patches the invoice status transition but does not remove this earlier product-lock pass.
- The cancellation migration also locks affected products in ascending product UUID order before validation/reversal.

**Corrected conclusion:** the source migration chain currently has a consistent ascending product-ID lock order for invoice posting and cancellation. The previously described posting deadlock scenario is not supported by the current function definition, and no posting-lock refactor is warranted on that basis.

A regression test, `supabase/tests/invoice_posting_lock_order.sql`, now checks the installed private posting-core definition in the disposable clean-room database. It verifies that the complete product lock pass appears before stock validation and movement insertion. This is a structural regression guard, not a substitute for a future two-session concurrency test of the receipt processor.

This correction is source-level and clean-room only. It does not claim that any live Supabase database has been changed.

## Gaps and implementation requirements

- Common receipt intake must cover all three manual-stock actions and invoice stock-post/cancel operations.
- Keep old direct stock mutation paths closed until replacement wrappers are ready; do not restore authenticated access to private cores as a workaround.
- Preserve user-facing manual stock functionality by switching clients and wrappers atomically in a coordinated release.
- The legacy invoice posting core must only run inside guarded receipt processing after predecessor validation.
- Validate all newer same-product stock movements against declared predecessors under stable product locks.
- Lock all affected products for a multi-product invoice in stable order before writing any movement.
- Commit receipt, movements, invoice status transition and audit result atomically.
- Distinguish deferred predecessors from terminal rejection in sync inbox and acknowledgements.
- Reconcile old queued stock commands and legacy provisional invoices without inventing their order.

## Interim receipt foundation and legacy processor containment — 2026-12-19

- `20261219120000_stock_operation_receipt_foundation.sql` creates a receipt table with per-store device-sequence and command uniqueness, immutable payload identity and one-time queued-to-terminal state transition.
- `20261219133000_persist_stock_sequence_and_basis_in_sync_inbox.sql` validates and persists stock sequence/basis metadata; it accepts legacy rows with both metadata fields null.
- `20261219140000_hold_legacy_stock_inbox_processing.sql` prevents queued stock commands entering the old batch processor.
- `20261219143000_guard_single_item_legacy_stock_processing.sql` removes stock commands from the single-item processor allowlist.
- `supabase/tests/stock_operation_receipt_schema.sql`, `stock_sync_envelope.sql`, and `stock_sync_legacy_processor_guard.sql` cover receipt immutability, envelope validation and both legacy processor guards.

### Clean-room CI

On commit `308e1aa113e795a1c2a50f8b738aa19536c0b7ed`:
- Accounting core tests: success, run `50426755962`.
- Supabase migration clean-room replay: success, run `50426752089`.

On documentation-only commit `40526767c9ea9194316c415ca8002c0c2db526c2`:
- Accounting core tests: success, run `50458330590`.
- Migration clean-room replay was still running at last check (run `50458323633`).

These are disposable local database tests only. They do not mean migrations were applied to live `hesab-man-test`.

### Remaining limits

- Receipt table remains dormant: no intake RPC inserts receipts and no processor validates dependencies or applies stock mutations.
- Stock inbox commands remain queued by design.
- Online-first invoice posting still uses `public.post_invoice` without receipt ordering.
- In the branch clean-room schema, legacy manual-stock public wrappers fail closed because their private cores are revoked; this currently sacrifices direct-RPC availability until receipt-backed replacements are ready.
- Live staging previously showed older private-core grants still active due migration drift. Do not infer live security from branch source or clean-room CI.

## Required privilege inventory before any live migration

Against a disposable/staging schema, capture:
- `pg_proc`: schema, function name, identity arguments, SECURITY DEFINER, owner and ACL/EXECUTE grants;
- `pg_trigger` and `pg_get_triggerdef`: triggers on invoices, invoice_items, stock_movements, products, payments and checks;
- `pg_class.relrowsecurity` and `pg_policies`: RLS and policies on receipt, invoice, product and stock tables;
- `information_schema.role_routine_grants`: all authenticated/service_role grants on stock or invoice mutation functions.

Source review is not a substitute for live catalog inventory. No database changes have been made during this audit.

## Release gate

Do not enable server-authoritative offline stock posting until:
- manual stock and invoice operations share one receipt chain;
- every bypass path is routed or denied without breaking required user workflows;
- direct REST and forged-GUC security tests pass;
- two authenticated devices pass concurrency, retry, delayed predecessor and conflict tests;
- payment/check/settlement regressions pass.

PR #1 remains draft and unmerged. Production is out of scope.

## Client integration review — 2026-12-19

| Client path | Current behavior | Consequence |
|---|---|---|
| `captureAndSaveStockPostIntent(...)` | Allocates durable device sequence, captures per-product predecessors/basis, atomically saves local `stock_post_intents` and invoice metadata | Used by offline invoice posting; remains local/deferred until server receipt processor exists. |
| `postInvoiceDraft(...)` offline | Calls `captureAndSaveStockPostIntent(...)`; repeated requests reuse existing intent; legacy locally-posted invoices without intent fail closed | New offline invoice effects receive durable sequence/basis. |
| `postInvoiceDraft(...)` online manager | Syncs then calls `public.post_invoice`; locally posted offline invoices return `awaiting_stock_reconciliation` | Online-first posting still uses legacy invoice stock core. |
| `supabase-sync.js` | Includes `stock_commands`, not `stock_post_intents`; unknown command entities remain local/deferred | Prevents unsupported invoice intents reaching server. |
| `getProductInventory(...)` | Projects locallyPosted invoices and pending manual stock commands using durable sequence/basis | Local ordering exists; mixed legacy/new provisional operations fail closed. |

Completed: offline invoice posting is wired to `captureAndSaveStockPostIntent(...)`; browser test covers two invoice intents around a manual stock command.

Still required:
1. Keep `stock_post_intents` deferred until receipt intake/processing is implemented.
2. Route online invoice posting through receipt protocol.
3. Test offline invoice -> manual adjustment -> second invoice, retries, newer server movements and mixed legacy/new pending commands.
4. Provide explicit reconciliation for old provisional invoices without sequence/basis.

## Follow-up verification — 2026-12-19, commit 308e1aa

The behavioral test stages a valid stock command with sequence/basis, calls the public batch inbox processor, verifies zero rows processed and confirms no stock movement was created. The single-item allowlist guard is also present. The workflow replays all migrations on an empty disposable local Supabase database and runs receipt schema, stock envelope, legacy processor guard, invoice transition and authenticated PostgREST invoice mutation tests.

No live Supabase migration, grant, schema or data change was performed.


## Manual stock RPC access-boundary regression — 2026-12-19

Added `supabase/tests/stock_manual_rpc_access_boundary.sql` and wired it into `supabase-migration-replay.yml`.

The test asserts for all three legacy manual-stock public RPCs that:
- the public wrapper still exists and retains its authenticated EXECUTE grant;
- the wrapper remains SECURITY INVOKER, not SECURITY DEFINER;
- authenticated cannot EXECUTE the corresponding private mutation core.

This guards against accidentally turning the old RPCs back into a working direct-mutation path before receipt-backed replacements exist. It does not test the live Supabase catalog and does not restore the blocked manual-stock API.

The new test and workflow are committed separately; their CI runs are pending at the time of this update.
