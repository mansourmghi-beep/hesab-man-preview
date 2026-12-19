# Server-authoritative offline stock receipt protocol

Status: design only — no schema, RPC, grant, trigger, or deployment changes.
Target branch: `hesab-man-21-offline-foundation`.
Date: 2026-12-18.

## 1. Goal and non-goals

Make stock-changing operations from one device replayable in durable device order and safe against concurrent operations from another device. The server, not a client-side inventory projection, is the authority that decides whether an operation can be applied.

This protocol covers:
- manual opening stock and stock adjustments;
- invoice posting for purchase, sale, purchase return, and sale return;
- cancellation/reversal of eligible posted invoices.

It does not change the accounting valuation method, invoice arithmetic, or the approved offline-first user experience. It does not enable public invoice sharing.

## 2. Current-state findings

- The local client allocates a durable per-store/per-device sequence for invoice stock-post intents and manual stock commands, and captures a per-product observed watermark plus predecessor IDs.
- The global sync event sequence is a valid monotonically increasing observed watermark when the snapshot takes the maximum revision among synced `stock_movements` for the affected product. It is not a server-enforced capability.
- Existing manual stock RPCs lock a product row and are idempotent, but the batch RPC processes commands independently and has no shared invoice/manual predecessor receipt chain.
- The sync inbox currently applies a `stock_commands` row by calling the legacy batch core. It does not accept invoice stock-post intents.
- Existing `post_invoice` delegates to the legacy posting core; client-side basis metadata is not validated by that core.
- A missing inbox dependency must be deferred, not treated as a permanent rejection. The current generic inbox error classification must be reviewed before adding predecessor dependencies.
- Existing invoice cancellation has stable product locking, but the same server receipt/capability protocol must govern posting, cancellation and all other stock mutation entry points.

## 3. Durable server receipt

Introduce a private server-owned receipt table (working name `stock_operation_receipts`). Final column names are subject to migration review.

Required logical fields:
- receipt UUID primary key;
- store ID, device ID, authenticated actor ID;
- device sequence (positive integer);
- command ID (UUID), operation kind (`manual_stock`, `invoice_post`, `invoice_cancel`);
- entity ID and exact canonical payload hash;
- normalized affected product IDs;
- per-product base watermark and declared predecessor command/invoice IDs;
- status: `queued`, `applied`, `conflict`, `rejected`, or `blocked`;
- result/error code, created/processed timestamps.

Uniqueness:
- `(store_id, device_id, device_sequence)`;
- `(store_id, command_id)`.

A repeated command ID with the identical canonical payload returns the existing receipt. Reuse with a different payload is rejected and audited. A sequence collision with another command is a durable conflict; it must never silently overwrite an earlier receipt.

Only server-owned functions may insert/update receipts. Authenticated clients have no direct table privileges. Receipt payloads are immutable after intake; only status/result processing fields may transition through guarded server functions.

## 4. Intake contract

A strict intake function accepts one operation envelope:
- protocol version;
- store, device, command and entity IDs;
- positive device sequence;
- operation kind;
- canonical payload;
- affected-product basis (for every product: observed base watermark and ordered predecessor IDs).

The server validates:
1. authenticated actor is authorized for the store and owns/controls the registered device;
2. exact JSON key allowlist and supported protocol version;
3. all IDs and quantities are valid; no undeclared product can be introduced;
4. sequence and command uniqueness;
5. payload hash is stable and idempotent;
6. invoice is in a state eligible for posting/cancellation and belongs to the store;
7. invoice item set and product set exactly match the declared basis.

Intake stores the receipt durably. It does not claim that the stock operation has been applied.

## 5. Processing and dependency rules

Process operations in a deterministic order, with all product locks acquired in ascending product UUID order.

For every affected product:
- lock its product row;
- read the current stock ledger watermark and all movements newer than the receipt's base watermark;
- prove every such movement is represented by the receipt's declared predecessor chain and has an applied receipt;
- verify predecessor order and product membership;
- reject as `conflict` if an undeclared movement exists or the chain cannot be proven.

Dependency handling:
- predecessor absent or still queued: keep current receipt queued/deferred; this is not terminal.
- predecessor applied: it may satisfy the dependency.
- predecessor conflict/rejected/blocked: mark descendants blocked with a stable reason.
- never skip a predecessor and never infer order from wall-clock time, invoice date, or network arrival order.

For a multi-product invoice, all affected product locks and all dependency checks are completed before any stock movement is written. One invoice either posts fully with all its stock movements and receipt applied, or none of those writes commit.

## 6. Atomic application

A single server-owned transaction must:
1. lock the receipt, invoice, and all affected products in stable order;
2. re-check actor/store/device authorization and receipt payload hash;
3. re-check invoice state, totals, item rows, and exact product basis;
4. validate all per-product watermarks and predecessor chains;
5. write all stock movements;
6. transition invoice status to posted (or cancelled through the cancellation path);
7. write receipt result/status and audit log;
8. commit as one unit.

No success acknowledgement is returned before the transaction commits. Replays return the original receipt result and do not duplicate stock movements, invoice transitions, or audit effects.

For cancellation, preserve existing eligibility rules (including unpaid/settlement restrictions) and reverse only the exact original invoice movements. Lock the full affected product set before validation and reversal.

## 7. Close bypass paths (mandatory before enabling the protocol)

Inventory every public RPC, private SECURITY DEFINER function, trigger, and direct table mutation that can create stock movements or change stock-affecting invoice state.

Required outcomes:
- old `public.post_invoice(uuid)` must route through the receipt protocol or be revoked from authenticated callers;
- old `private.post_invoice_core(uuid)` must not remain executable by authenticated callers or callable through another exposed wrapper;
- direct authenticated UPDATE of invoice status from draft to posted must be denied by a trigger unless a server-owned transaction capability exists;
- caller-settable custom GUC flags such as `app.allow_invoice_post` are not authorization and must not grant transition rights;
- use a private capability/transaction marker that only the function owner can create, tied to the exact invoice, operation, and transaction; authenticated users cannot write or forge it;
- legacy `public.set_opening_stock`, `public.adjust_stock`, and `public.apply_offline_stock_batch` must route through receipt intake or be revoked after migration compatibility is addressed;
- audit payment, settlement, reversal, and cancellation functions to ensure they cannot bypass or accidentally invalidate the stock capability rules;
- review EXECUTE grants for all SECURITY DEFINER functions, including functions in the private schema.

Do not remove existing business functionality while closing bypasses. Keep payment/check flows intact and test their permissions independently.

## 8. Sync inbox integration

The inbound sync layer must stage both manual stock commands and invoice stock-post intents as receipt envelopes. Invoice headers/items must be available before processing the corresponding post intent.

The inbox processor must distinguish:
- transient/deferred dependency;
- applied;
- conflict;
- rejected validation;
- blocked descendant.

Do not classify a missing predecessor as terminal. Do not mark the inbox row applied until the receipt transaction commits. A retried inbox delivery must return the same receipt state.

## 9. Client acknowledgement and inventory display

Client sync state is derived from the server receipt:
- queued/deferred: pending; local provisional effect may be shown with an explicit pending indicator;
- applied: remove provisional effect and use synced stock movements;
- conflict/rejected/blocked: stop presenting a guessed inventory total as authoritative; show a product-scoped reconciliation state with a clear explanation and retry/review action.

A conflict for one product must not crash or hide the entire inventory list. Other products remain readable. Do not automatically reorder or rewrite the user's local commands to force a match.

Backup/restore must preserve command IDs, device sequences, receipt states, and unresolved dependencies. A restore must never reset a device sequence counter or replay a different payload under an existing command ID.

## 10. Required tests before implementation is considered complete

Database/transaction tests:
- identical command retry returns the same receipt and creates no duplicate movement;
- same command ID with changed payload is rejected;
- same device sequence with another command conflicts durably;
- predecessor arrives late: child stays queued, then applies after predecessor;
- predecessor conflicts: descendants become blocked;
- cross-device movement after captured watermark causes conflict unless it is an explicitly proven predecessor;
- a product update or invoice edit does not masquerade as a stock movement watermark;
- two devices posting against the same product concurrently serialize correctly;
- multi-product invoices lock products in stable order and are all-or-nothing;
- all four invoice kinds produce correct stock direction and exact cost snapshots;
- cancellation reverses only original movements and remains idempotent;
- manual opening/adjustments share the same receipt chain as invoice posting.

Security tests:
- forged GUC values cannot authorize posting/cancellation/settlement;
- direct REST invoice PATCH cannot set posted/cancelled status;
- legacy RPC calls cannot bypass receipt intake;
- authenticated cannot insert/update/delete receipts or capability rows;
- private SECURITY DEFINER functions have no unintended authenticated EXECUTE grants;
- one store/device cannot submit another store/device's receipt.

Regression tests:
- payment, mixed cash/check settlement, check transitions, payment reversal, supplier balance and invoice reports remain correct;
- offline capture and two-tab durable sequence allocation remain correct;
- backup/restore preserves pending receipt dependencies;
- browser UI maps conflicts to product-scoped reconciliation instead of a global inventory failure.

## 11. Implementation sequence and gates

1. Inventory all relevant SQL functions, triggers, grants, RLS policies and stock mutation paths; publish a bypass matrix.
2. Finalize canonical envelope, hash rules, receipt state machine, and compatibility/migration strategy.
3. Add database tests against a disposable clean-room Supabase stack.
4. Implement receipt schema and private intake/processor functions in a new reviewed migration.
5. Close legacy bypasses in the same coordinated release; do not deploy a half-enabled protocol.
6. Add sync inbox staging/acknowledgement and client receipt handling.
7. Wire invoice posting to the new protocol only after server tests pass.
8. Run two authenticated device sessions with concurrent operations, retries, delayed predecessors and conflict recovery.
9. Review all accounting/security regressions before proposing merge.

No schema, grants, RPC, trigger, or staging database changes are authorized by this design document. Production remains out of scope. Keep the PR draft and unmerged until explicit user approval.
