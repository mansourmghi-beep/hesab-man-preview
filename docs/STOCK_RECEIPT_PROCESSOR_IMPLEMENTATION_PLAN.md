# Server-authoritative stock receipt processor — implementation contract

Status: design only; no live schema or database changes.
Branch: `hesab-man-21-offline-foundation`.
Date: 2026-12-19.

## 1. Current verified boundary

- `public.stock_operation_receipts` is a private-to-server RLS table with unique store/device sequence and store/command ID.
- Receipt payload identity is immutable; only queued -> one terminal status is permitted.
- Stock sync envelope stores sequence and versioned product basis in `sync_inbox`.
- Both legacy sync inbox processors exclude `stock_commands`; these remain queued.
- In the clean-room migration chain, manual-stock public wrappers are SECURITY INVOKER and their private SECURITY DEFINER cores have no authenticated EXECUTE grant. The public wrappers are consequently fail-closed for authenticated users until replaced.
- Online manager invoice posting still calls `public.post_invoice`; it is not receipt-ordered.
- Receipt table has no intake RPC and no processor. It is dormant.

## 2. Non-negotiable invariants

1. A device sequence is unique within a store/device and is never reused, including after rejected commands. Server receipt arrival may be out of order; predecessor dependencies, not arrival timestamps, determine execution order.
2. A command ID is idempotent within a store. Same ID + same canonical payload returns the existing receipt; same ID + different payload is rejected.
3. Server computes canonical payload hash. Never trust a client-supplied hash as proof of payload integrity.
4. Actor, store, device ownership, role and operation scope are derived/validated server-side from auth and registered device rows. Client cannot choose actor identity.
5. The receipt payload, affected product set and stock basis become immutable at intake.
6. All product rows affected by a multi-product operation are locked in ascending UUID order before validating stock or writing movements.
7. For each affected product, every declared predecessor must exist and be terminal-applied. Missing/queued predecessor defers processing; conflict/rejected/blocked predecessor blocks descendants.
8. Compare the observed per-product server movement watermark to the submitted base revision. Any newer unaccounted movement requires reconciliation; never silently rebase a stock-affecting operation.
9. Receipt terminal state, stock movements, invoice status/capability, audit record and processor result commit in one transaction. No partial stock application.
10. A retry of an already terminal command returns its stored result and never writes a second movement.
11. No authenticated client receives direct table access to receipts or private processor cores.
12. Legacy queued stock commands and invoices without basis are quarantined for reconciliation; never invent their sequence.

## 3. Intake RPC contract

Proposed public API: `public.submit_stock_operation_receipt(p_operation jsonb)`.

The RPC must:
- require authenticated user and owner/admin/manager role for stock changes;
- validate registered, active device ownership and store membership;
- accept only a strict versioned envelope with exact keys;
- validate operation kind: `manual_stock`, `invoice_post`, `invoice_cancel`;
- validate entity UUID, command UUID, positive safe sequence, affected product UUIDs (sorted unique), and `stock_basis.version=1`;
- validate operation-specific payload shape and ensure affected products exactly match the canonical operation payload (invoice items for invoice post; original stock movements for cancel);
- normalize/canonicalize JSON on the server and compute SHA-256 hash from the canonical representation;
- perform idempotency lookup before insert; compare all immutable fields on duplicate;
- enforce per-device sequence uniqueness, but do not require receipt arrival order to be monotonic: network retries and multi-batch delivery can make sequence N arrive before N-1. Accept a unique out-of-order receipt as queued, and defer it until every declared predecessor is applied. Never accept a duplicate sequence or infer that a missing sequence is harmless. The client allocator itself must remain strictly monotonic and durable;
- insert only a queued receipt. Intake must not mutate products, invoices or stock movements.

The receipt table's current unique constraints provide duplicate guards but do not by themselves prove monotonic sequence order or payload-to-affected-product correctness. Those checks belong in the RPC.

## 4. Processor contract

Proposed private entry: `private.process_stock_operation_receipt(p_receipt_id uuid)`; batch wrapper may claim queued rows with `FOR UPDATE SKIP LOCKED`.

Transaction sequence:
1. Lock receipt row. If terminal, return stored result.
2. Revalidate immutable server-owned actor/device/store relationship and operation-specific authorization.
3. Load declared dependencies from each product basis. Resolve invoice IDs and stock command IDs to their receipts/operations; require the referenced operation's receipt to be applied. Do not treat mere inbox arrival as applied.
4. If any predecessor is absent or queued, return a retryable/deferred outcome without terminalizing the receipt.
5. If any predecessor is terminal conflict/rejected/blocked, terminalize this receipt as blocked with stable reason and no mutation.
6. Lock all affected product rows in sorted order. Re-read all relevant stock movements and the per-product revision watermark after locks.
7. Require exact basis checkpoint match. Any movement newer than `base_stock_revision` not explained by an applied predecessor is a conflict/reconciliation requirement.
8. Validate quantity, cost snapshot, invoice state, original invoice linkage, no-payment/no-return cancellation constraints, and no-negative-stock rules.
9. Apply operation through trusted internal core(s) without opening private core EXECUTE to authenticated users. Invoice posting must create stock movements and post status under the existing transaction capability. Cancellation must reverse exact original per-product quantity and cost basis; do not rely on `min(unit_cost_toman)` where original movement cost totals can differ.
10. Write audit event and terminal receipt result in the same transaction. Any raised exception rolls back all effects; then a separate controlled path may mark a deterministic rejected/conflict result, never a partial applied state.

## 5. Operation payloads

### Manual stock
- opening: one product, positive quantity, explicit non-negative unit cost, notes, idempotency command ID.
- adjustment_in: one product, positive quantity, explicit non-negative unit cost, required reason.
- adjustment_out: one product, positive quantity, cost calculated from validated current stock valuation, required reason.
- The server must reject opening stock if any stock movement already exists for the product.

### Invoice post
- Reference a persisted draft invoice ID; do not accept a client-supplied movement list as authority.
- Server loads invoice header/items and derives distinct affected product IDs, quantities, costs and movement types.
- Verify draft immutable fields and item set have not changed since basis capture.
- Use current invoice core validation for totals, discount and stock availability, with all product locks acquired before any stock writes.
- On successful application, invoice status transition capability and receipt terminal result are in the same transaction.

### Invoice cancel
- Reference posted invoice ID and reason.
- Server derives affected products from original invoice stock movements.
- Preserve exact original cost amounts per product when creating reversal movements.
- Keep existing payment and return restrictions; payment reversal remains a separate financial workflow and does not silently authorize stock cancellation.

## 6. Sync integration and client acknowledgement

- New manual stock sync command and invoice stock intent must be transformed into the same receipt intake envelope; do not pass through legacy batch stock core.
- The sync inbox may remain a transport/staging layer, but receipt ID and terminal result must be linked to the inbox command.
- Pull/ack must never advance a device cursor past unacknowledged receipt outcomes.
- A queued/deferred receipt remains pending locally and does not clear the local provisional effect.
- Applied receipt replaces the local provisional effect with canonical server movements exactly once.
- Conflict/rejected/blocked receipt removes the provisional effect only after the client stores the canonical terminal outcome and exposes reconciliation UI.
- Backups preserve local commands, sequence allocator, receipt IDs, basis, pending state and last acknowledged cursor.

## 7. Required test matrix before enabling

- forged actor/store/device, inactive device, wrong role, malformed/extra JSON keys;
- same command same payload retry; same command different payload; duplicate sequence; out-of-order arrival; missing sequence gap;
- two concurrent receipts for same product from separate devices;
- multi-product invoices with overlapping products and reverse item ordering (deadlock avoidance);
- predecessor queued, applied, conflict, rejected, blocked and missing;
- a newer remote movement arriving after local basis capture;
- invoice items edited after intent capture;
- invoice post retry after server commit but before client acknowledgement;
- cancellation retry, return exists, payment exists, negative stock prevention, exact cost reversal;
- manual opening duplicate, adjustment in/out, insufficient stock, missing cost history;
- sync inbox legacy command stays held; new command enters receipt path only;
- full authenticated two-device pull/submit/process/ack/restart/backup-restore round trip;
- regression suite for payments, cheque transitions, settlement, returns, invoice numbering and financial reports.

## 8. Rollout order

1. Keep all current legacy stock inbox holds and private-core revocations.
2. Implement intake RPC + catalog/ACL tests only.
3. Implement processor for manual stock operations on disposable DB, with concurrency and idempotency tests.
4. Add invoice post/cancel adapters and verify transaction capability integration.
5. Wire clients and inbox receipt acknowledgement behind a feature flag.
6. Run two-device authenticated e2e and browser regression.
7. Review live staging catalog drift and migration plan; apply to staging only after explicit user approval.
8. Enable UI functionality only after the staging run is verified; production requires separate approval.

## 9. Explicit non-goals

- Do not apply migrations to live Supabase in this work.
- Do not alter Daruyar or use its Supabase projects.
- Do not merge PR #1 or move production data.
- Do not restore authenticated EXECUTE on legacy private stock cores.
- Do not claim physical scanner, camera or printer tests complete until tested on actual devices.
