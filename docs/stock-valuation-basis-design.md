# Stock valuation basis and cross-device offline ordering

## Status

Design checkpoint only. No schema migration, database write, production change, or merge is included in this document.

## Problem

The stock journal's server revision records arrival order. A device can create an invoice offline using a stock valuation that becomes stale before that invoice reaches the server. Reordering the local display cannot repair the accounting result because the posted invoice item already contains a cost snapshot.

## Required invariant

A stock-affecting invoice may be posted only if the stock basis used to calculate every affected product line is still valid at the server's serialized posting point. A mismatch must leave the invoice draft and all existing ledger rows unchanged and create an explicit, reviewable conflict. Never silently recalculate a historical sale's cost at sync time.

## Existing implementation facts verified

- `prepareInvoiceDraft` currently writes only the invoice header and invoice-item snapshots. It does not capture stock revisions or predecessor command IDs.
- `postInvoiceDraft` marks a local invoice with device-only `localMetadata.locallyPosted/localPostedAt`; that metadata is intentionally not part of the sync payload.
- `toSupabaseSyncChange` forwards the payload unchanged, while `private.apply_invoice_draft_sync_core` enforces a strict allowlist for both `invoices` and `invoice_items`.
- The current invoice header RPC stores only its explicitly enumerated columns. Adding a JSON field only to the client payload will therefore be rejected or discarded; server schema and allowlists must change together.
- The server posting path creates stock movements from invoice items. The current stock projection places all locally posted invoices after all server movements, which is not a valid cross-device ordering rule.

## Proposed typed contract

Add a nullable `stock_basis` JSONB column to `public.invoices` (or an equivalent normalized child table if query plans and constraints favor it). It is system-generated, not user-editable. Version the contract:

```json
{
  "version": 1,
  "products": [
    {
      "product_id": "uuid",
      "base_stock_revision": 12345,
      "predecessor_invoice_ids": ["uuid"],
      "predecessor_stock_command_ids": []
    }
  ]
}
```

Rules:

1. One product entry per unique product in the invoice; sort entries by product UUID before serialization.
2. `base_stock_revision` is the latest server revision of that product's stock journal observed by this device at the time the local invoice is prepared. It is not a wall-clock timestamp.
3. Predecessor arrays contain only earlier, locally pending stock-affecting commands for that same product, in their durable local queue order. Never infer order from invoice date or local clock.
4. An invoice created after a prior local invoice has to include that invoice ID as a predecessor for each shared product. Pending stock commands need their own predecessor IDs as well; the server must be able to prove they were applied before accepting the dependent invoice.
5. The token must be captured atomically with the local invoice + invoice-item command batch. If a consistent local snapshot cannot be obtained, fail closed and do not mark the invoice locally posted.
6. Existing/legacy invoices without a basis are not silently treated as having a valid basis. They need a separately reviewed compatibility policy.

## Server validation and posting

The server posting transaction must lock all affected product rows in stable UUID order. For every product it must:

- verify the submitted base revision is a real stock-journal checkpoint for that product;
- enumerate later stock movements and permit only movements whose originating command/invoice IDs are declared predecessors;
- verify every declared predecessor is already applied and posted, and that predecessor dependencies are acyclic and same-store;
- reject undeclared intervening movements as a stock valuation conflict;
- perform all validation before inserting any movement or changing invoice status;
- post all lines and stock movements atomically, retaining the invoice's captured cost snapshots.

All invoice kinds that affect stock must be checked: sale, purchase, sale return, and purchase return. A conflict must be durable and visible, and must block dependent descendants. Retry of an already applied command must remain idempotent.

## Local capture and projection

The local capture code must read, in one IndexedDB read transaction, the product's latest server journal revision, all relevant pending stock commands, and prior locally posted invoice headers/items. It must build a deterministic dependency chain and store the basis in the invoice sync payload. The same basis must be included in the portable backup and restored unchanged across devices.

The stock projection must merge server movements and local movements by validated dependency order, not by concatenating server rows followed by local rows. If an unresolved predecessor or valuation conflict exists, the affected product's cost projection must be marked unavailable/needs reconciliation rather than presenting a misleading average cost.

## Required regression scenarios

- Offline phone sale, online laptop purchase, then phone sync: conflict; no wrong COGS posted.
- Offline phone purchase, online laptop sale, then phone sync: conflict; no retroactive reorder.
- Two sequential offline sales on one device: first applies, second validates against the first predecessor and applies once.
- Two sequential offline purchases followed by a sale: dependency chain applies in order and valuation matches the local calculation.
- No intervening stock changes: invoice posts normally.
- Retry of an already applied command: idempotent, no duplicate stock movement.
- Conflict on a predecessor: descendants remain blocked and no partial posting occurs.
- Backup/restore to another device preserves basis and predecessor metadata.
- Concurrent posts touching multiple products acquire locks in deterministic order and do not deadlock.
- A legacy invoice without a basis follows the explicitly approved compatibility path.

## Implementation boundary

This is a coordinated change across database schema, invoice sync allowlists, local invoice creation, stock projection, backup/restore, posting RPC, conflict UI, and regression tests. A server-only comparison against current average cost is insufficient: it misses ordering errors involving offline purchases and can create false conflicts due to legitimate rounding and predecessor movements. No database migration should be applied until the complete end-to-end implementation and test plan are reviewed on the isolated work branch.


## Implementation checkpoint — contract helper

A pure client-side contract helper now exists at `apps/shared/stock-basis.js`, with tests in `apps/shared/stock-basis.test.js`. It validates version 1, UUID identities, nonnegative server revisions, duplicate products, and duplicate predecessor IDs. It sorts product entries deterministically but deliberately preserves predecessor order exactly as supplied. The helper does not capture revisions, infer predecessor order, alter invoice payloads, or claim server acceptance. It is groundwork only; capture and end-to-end integration remain blocked until a durable local sequence and the server allowlist/schema/posting transaction are implemented together.


## Read-only staging verification — 2026-12-18

The isolated Hesab Man staging project was queried read-only. No SQL writes or migrations were run.

- `public.invoices` currently has no `stock_basis` column.
- `private.apply_invoice_draft_sync_core` has an explicit invoice payload allowlist. It rejects every extra invoice key, and its insert/update statements enumerate the current invoice columns. A client-only `stock_basis` property cannot reach the stored invoice.
- `private.post_invoice_core` locks affected product rows in stable product-ID order and checks that aggregate quantity will not become negative. It then inserts stock movements using the invoice line's stored cost snapshots and the invoice's `issued_at` as `occurred_at`. It does not validate the stock revision or the predecessor history represented by the local device's valuation.
- `postInvoiceDraft` currently records local posting in `localMetadata` using `localPostedAt`. That is device-local metadata, not part of the invoice draft sync payload.
- The draft's initial insert command is already queued before local posting. The sync queue treats command payload identity as immutable. Mutating only the local invoice entity after enqueue would create an entity/command mismatch and is not a safe integration.

### Consequence

Do not add a local-only capture and then allow the existing online `post_invoice` RPC to proceed: that would preserve the unsafe server behavior and give a false impression that the valuation guard is active. The safe implementation must be deployed as one coordinated protocol change: schema + invoice-draft allowlist/write path + local capture/command update strategy + atomic server post validation + conflict handling + regression tests. Until that is complete, this remains a documented risk, not a fixed behavior.


## Implementation decision — preserve immutable draft commands

Further inspection confirms that `saveLocalEntityBatch` writes invoice entities and sync commands in one IndexedDB transaction, and command identity includes the complete payload. The outbox intentionally rejects a second payload for the same command ID. The invoice draft may already have reached the server before the user presses “post”.

Therefore, attaching `stock_basis` by mutating the already-queued invoice draft is not a valid protocol. It would either fail idempotency validation or make the local entity differ from its queued command.

The implementation should separate **draft synchronization** from **stock posting intent**:

1. Keep existing invoice/invoice-item draft commands immutable.
2. On local posting, create a new idempotent stock-post command (one command per invoice) containing the invoice ID, captured versioned stock basis, and deterministic per-device sequence.
3. In a single IndexedDB readwrite transaction, read latest server stock revisions, prior unresolved stock-post commands, and the per-device sequence counter; append the command and advance the counter atomically. Never use timestamps to determine predecessor order.
4. Push this command through a dedicated, explicitly allowlisted sync entity/RPC path. Do not overload `stock_commands`, which represents manual stock adjustments and has a different ledger payload.
5. The server posting RPC consumes the stock-post command idempotently, locks invoice and products in stable order, validates basis and predecessor chain, and posts invoice plus movements in one transaction. The legacy direct `post_invoice` entry point must use the same guard or be restricted; otherwise it remains a bypass.
6. Acknowledgement, durable conflicts, descendant blocking, and backup/restore must include the new command type. Local stock projection must apply pending stock-post commands in sequence and mark dependent valuations unavailable when a predecessor conflicts.

### Required schema and API surface

- Dedicated local IndexedDB outbox store and sequence metadata with stable command IDs and unique per-store/device sequence numbers.
- Dedicated server sync entity/inbox handler with strict payload validation and same-store/device ownership checks.
- Durable server posting receipt keyed by command ID, preventing duplicate invoice transitions or stock movements on retries.
- One guarded posting implementation for online and offline callers. No alternate path may post a stock-affecting invoice without basis validation.
- Backup envelope support for the new stores and cross-device restore rules that preserve sequence/dependency metadata without importing device cursors.

This is the chosen implementation direction, not yet implemented. It avoids rewriting immutable draft commands and closes the direct-RPC bypass that would undermine valuation validation.


## Client intent contract checkpoint

A pure helper now defines the immutable `stock_post_intents` command envelope in `apps/shared/stock-post-intent.js`, with focused tests in `apps/shared/stock-post-intent.test.js`. It validates store/device/actor/invoice/command UUIDs, a positive explicit device sequence, timestamp validity, and the versioned per-product stock basis. It emits an insert-only command with a dedicated entity type and keeps the sequence independent of timestamps.

This helper intentionally does not allocate the sequence, read IndexedDB, enqueue the command, change the existing invoice posting flow, or communicate with Supabase. It is not yet safe to enable: the durable local allocator, backup semantics for its sequence state, sync transport allowlist, server inbox dispatch, guarded posting receipt, and direct-RPC bypass closure must land together. No schema or database changes have been applied.


## Server inbox integration checkpoint

A read-only inspection of the staging inbox dispatcher confirms the exact integration points:

- `private.process_sync_inbox_core` explicitly dispatches invoices/items, payment commands, independent payments, staff commands, and manual `stock_commands`. A new stock-post intent must have its own dispatch branch and strict payload validator.
- `private.process_sync_inbox_batch_core` has an explicit priority order. The stock-post intent must run only after invoice and invoice-item draft commands have been applied; otherwise a valid post can arrive before its draft rows.
- The current batch ordering applies invoice headers before invoice items, but a post-intent must be ordered after both and must verify the invoice is still an active draft.
- The public `post_invoice(uuid)` wrapper currently calls `private.post_invoice_core` directly. Merely adding a guarded inbox handler would not be sufficient: the shared posting core must require a validated basis/receipt, and the direct wrapper must not permit bypass.
- Existing stock adjustment commands use a separate ledger operation and cannot safely stand in for invoice posting.

This confirms the new protocol needs coordinated edits to the client allowlist, inbox processing order and dispatcher, durable command receipt, guarded posting core, and direct RPC wrapper. No staging DDL has been applied.


## Durable local sequence checkpoint

`saveStockPostIntent` now allocates a per-store/per-device monotonic sequence and writes the immutable intent into the canonical `sync_commands` outbox in one IndexedDB read-write transaction. The counter is stored in the existing `device_settings` store under a store+device-scoped key, avoiding a schema-version bump. A retry with the same command ID returns the original command without incrementing the counter; a reused ID with a different invoice or basis is rejected.

Focused repository tests cover first allocation, next allocation, retry idempotency, and payload mismatch. The current fake IndexedDB harness verifies transaction-level behavior in a single execution context; true concurrent-tab serialization still requires a browser IndexedDB test.

Important boundary: this is not yet wired into `postInvoiceDraft`, invoice creation, backup/restore export/import, or sync transport/server inbox. `stock_post_intents` is intentionally not added to the current sync allowlist, so these commands must not be sent until the server-side contract and authorization path are deployed together. The sequence allocator is groundwork, not an enabled posting workflow.

## Durable intent sync isolation checkpoint

The local `stock_post_intents` command is intentionally not part of the currently
supported Supabase entity set. The generic sync loop now leaves unsupported
durable command contracts pending and reports them as
`deferredUnsupportedCommands`, while continuing to push supported accounting
commands in the same session. This prevents a future stock-post intent from
being passed to `receive_sync_batch` before its server contract exists, and
prevents it from blocking ordinary invoice/product/payment synchronization.

A regression test covers a pending stock-post intent alongside a supported
product command: only the supported command is pushed; the intent remains
queued and is not marked sending.

The intent is still not wired into invoice posting. The current invoice posting
path locally marks a draft as posted and then uses the existing server
`post_invoice` RPC; stock-basis capture, predecessor sequencing, server-side
validation, durable conflict handling, and coordinated invoice/intent
persistence remain prerequisites before replacing that path.


## Manual stock-adjustment ordering audit — 2026-12-18

A client-code audit found that the current per-device sequence allocator covers only the new `stock_post_intents` contract. Existing manual inventory operations are created by `createStockCommand` and saved through the generic `saveLocalEntity` path. They do not receive a durable stock sequence or predecessor metadata.

This means the current allocator alone cannot yet produce a complete predecessor chain for a product. In particular, a local invoice must not claim that its basis is complete while an earlier offline opening/adjustment command is still pending.

Required extension before capture is enabled:

1. Introduce one shared per-store/per-device stock operation sequence for both invoice-post intents and manual stock commands.
2. Assign sequence numbers atomically with each command's outbox insert; retries must reuse the original sequence.
3. Preserve the existing manual stock command server contract until a coordinated server validator is ready. Client-only sequence metadata must not be mistaken for server-enforced ordering.
4. Capture predecessor IDs from the durable sequence, not from timestamps, array iteration order, or `localUpdatedAt`.
5. Add regression tests for offline adjustment → invoice, invoice → adjustment, two adjustments, and backup/restore with mixed command types.

Until this shared sequencing protocol and server enforcement exist, do not calculate or post a supposedly validated stock basis from the current local queue. This audit is a blocker clarification, not a change to live posting behavior.


## Shared local stock-operation sequence checkpoint — 2026-12-18

The durable per-device counter is now also allocated for existing manual `stock_commands`, not only `stock_post_intents`:

- Standalone manual stock-command saves allocate the next sequence in the same IndexedDB read-write transaction as the entity/outbox insert.
- Batched product + opening-stock creation allocates the stock sequence in its existing atomic batch transaction.
- The queued command stores `stockSequence` as local queue metadata. The sync serializer forwards only the established server command fields, so this metadata does not alter the current Supabase payload contract.
- Retries reuse the original queued command and sequence; they do not consume another number.
- Both manual stock commands and future invoice-post intents use the same `stock-sequence:<store>:<device>` counter key.

Focused tests now cover standalone allocation/retry and sequence allocation in the batched opening-stock path.

Important boundary: this establishes a durable local ordering number, but does not yet attach predecessor lists, establish cross-device total order, or cause the server to enforce the sequence. It is not safe to treat the number as a server-validated stock basis. Local inventory projection still has its existing ordering limitation, and the invoice posting path remains unchanged.


## Pure predecessor-capture helper checkpoint

`captureStockBasisFromSnapshot` now derives a version-1 basis from a caller-supplied, already-consistent local snapshot. It uses the latest locally observed server revision per product and orders matching earlier manual stock commands / stock-post intents by the durable per-device `stockSequence`. It rejects missing sequences for unresolved predecessors, duplicate sequence values, and sequences that are not earlier than the new intent. A legacy unsequenced command is skipped only when matching server stock-movement evidence exists for every affected product.

Focused tests cover multiple products, duplicate invoice lines, mixed manual/invoice predecessors, deterministic ordering, and fail-closed cases.

This helper is pure and is not yet called by `postInvoiceDraft`. It does not open IndexedDB, guarantee snapshot consistency, persist a stock basis, or authorize posting. The required next step remains one IndexedDB readwrite transaction that reads invoice/items, local stock movements, prior queue commands, and sequence counter, then persists the captured intent and local projection atomically. Server validation and direct-RPC bypass closure remain mandatory before enabling it.


## Atomic local snapshot capture checkpoint — 2026-12-18

`captureAndSaveStockPostIntent` now provides the next local persistence primitive. It opens one IndexedDB read-write transaction spanning `local_entities`, `sync_commands`, and `device_settings`; reads the invoice, its item rows, all locally mirrored stock movements, the device command queue, and the shared sequence counter; derives the per-product stock basis from that consistent snapshot; then writes the immutable `stock_post_intents` command, advances the sequence, and records the local invoice posting marker plus basis/command ID in the same commit.

Retries discover the command ID from invoice-local metadata and return the original command without consuming a second sequence. A pending predecessor with no durable sequence fails closed and aborts the transaction, leaving the invoice marker, outbox, and counter unchanged. Focused repository tests cover atomic success, retry, and fail-closed rollback.

**Enablement boundary:** this API is deliberately not yet wired into `postInvoiceDraft`. The current online posting path still invokes the legacy `post_invoice` RPC directly, which has no stock-basis validation. Wiring this local capture into that path before the guarded server protocol exists would create a false safety guarantee. The intent entity remains excluded from Supabase sync; no schema migration, staging write, or production change has been made.


## Server posting and inbox audit — 2026-12-18

A read-only inspection of the isolated staging database verified the active server behavior and exposed the remaining enforcement boundary:

- `public.post_invoice(uuid)` is executable by `authenticated` and directly calls `private.post_invoice_core(uuid)`. The wrapper itself is invoker, but the core is `SECURITY DEFINER`; the core checks store membership/role and invoice arithmetic/stock quantity, not a stock-basis token or predecessor chain. A client-side guard or a new inbox-only handler would therefore be bypassable through this existing RPC.
- `private.process_sync_inbox_core` currently dispatches invoice drafts/items, payments, staff commands, and manual stock commands. It has no `stock_post_intents` branch.
- `private.process_sync_inbox_batch_core` orders invoice headers, return headers, invoice items, and command entities by broad entity class and `received_at`. It has no device stock-sequence dependency resolver.
- `private.apply_invoice_draft_sync_core` strictly rejects unknown invoice header keys and explicitly inserts/updates the invoice columns. It does not persist a stock basis on invoice drafts.
- The current manual stock-command payload is strict and does not include the local `stockSequence`. That sequence currently exists only as client outbox metadata; the sync serializer omits it. The server therefore cannot yet verify a declared order among multiple manual stock commands from one offline device.

### Required server protocol refinement

The implementation must make the server, not the client, authoritative for the order:

1. Extend the wire contract for **both** manual stock commands and invoice-post intents with a validated per-device sequence. Persist a unique `(store_id, device_id, sequence)` receipt/operation record. Keep the existing manual-stock ledger semantics; do not reinterpret a stock adjustment as an invoice.
2. Add a dedicated intent dispatch branch. It must verify device ownership, actor/store membership, invoice ownership and active draft status, exact payload keys, sequence uniqueness, and every predecessor's applied receipt and lower sequence.
3. At posting time, lock the invoice and all affected product rows in stable UUID order. For each product, inspect stock-movement sync revisions after the captured base checkpoint. Every intervening movement must map to a declared predecessor for that product; any undeclared movement creates a durable valuation conflict and leaves invoice status and stock ledger unchanged.
4. A predecessor may itself be waiting in the inbox. The batch processor must defer a dependent intent until its predecessor receipt is applied; it must not mark the dependent intent rejected merely because the predecessor has not yet been processed. A predecessor conflict/rejection must durably block all descendants.
5. The guarded posting core must be the only code path that inserts invoice stock movements. Keep the legacy `post_invoice(uuid)` signature only if it is changed to require an already validated intent/receipt; otherwise revoke its authenticated execution and provide a safe replacement. Do not leave an alternate RPC that can post without validation.
6. Persist an idempotent posting receipt keyed by the intent command ID and invoice ID. Retries return the prior result without duplicating stock movements or audit entries.
7. Only after server receipt and stock movements are confirmed should local invoice projections transition from locally queued to server-posted. Until then, keep local projection separate and visibly pending/conflicted.

No schema, grants, function definitions, or staging data were changed during this audit. The client sequence metadata is not yet a server guarantee, and the legacy posting RPC remains a known bypass.


### Client wire-sequence checkpoint — 2026-12-18

New local manual stock commands already receive an atomic per-device `stockSequence`. The Supabase sync serializer now copies that value to the outgoing stock-command payload as `device_sequence` without mutating the persisted local payload. A regression test verifies the wire field and local immutability.

This is only a transport-contract prerequisite: the currently deployed staging inbox processor still ignores `device_sequence`. No server ordering guarantee exists until the reviewed server migration validates and persists it. Legacy queued stock commands without a sequence remain serializable for compatibility, but must never be treated as a verified predecessor by the future guarded posting protocol.


### Inbox retry semantics refinement — 2026-12-18

The live staging definition of `private.process_sync_inbox_batch_core` was inspected. It catches SQLSTATE `55000` as a terminal rejection, while unclassified transient errors are counted as retryable. Therefore a missing predecessor must **not** be signaled by raising `55000` (or any of the other terminally classified SQLSTATEs). The future intent handler must instead return a non-terminal `deferred`/ `retryable` result while leaving the inbox row queued and without creating a failed receipt. The batch wrapper should count that result as retryable/deferred for observability.

Once a predecessor is terminally conflicted or rejected, descendants must receive a durable blocked result rather than being retried forever. This requires explicit receipt states (at minimum queued/applied/conflict/rejected/blocked) and a distinct distinction between “not received yet” and “received but failed.” The existing inbox `status` and `sync_conflicts` rows alone do not provide that complete per-device stock-operation receipt model.


## Server receipt protocol — concrete schema and state machine (design only)

The staging schema inspection confirms that `sync_inbox` records delivery and processing status, but it is not a sufficient stock-operation receipt ledger. Its current uniqueness/idempotency model does not express a device sequence, predecessor graph, or durable descendant-blocking state. `stock_movements` identifies its source by `source_type/source_id` and device/idempotency key, but has no direct sequence column. The invoice table has no stock-basis column.

### Proposed dedicated receipt table

Use a dedicated table (proposed name: `stock_operation_receipts`) rather than overloading `sync_inbox` or `stock_movements`. Minimum fields:

- `id` UUID primary key.
- `store_id`, `device_id`, `actor_user_id` UUID, each tied to existing store/device membership.
- `device_sequence` positive BIGINT.
- `command_id` UUID, unique within a store.
- `operation_kind` constrained to `manual_adjustment` or `invoice_post`.
- `entity_id` UUID (stock command ID or invoice ID).
- `payload_hash` for immutable retry identity; never accept a second payload under the same command ID.
- `status` constrained to `queued`, `applied`, `conflict`, `rejected`, `blocked`.
- `predecessor_command_ids` UUID array or normalized dependency rows.
- `result` JSONB and timestamps.

Required uniqueness: `(store_id, device_id, device_sequence)` and `(store_id, command_id)`. Add an index for queued receipts by store/device/sequence and an index for predecessor lookup. Enforce positive sequence and legal status transitions in server code; do not rely on client validation.

### Receipt intake and processing

1. Intake validates the authenticated actor, active device ownership for the same store, exact entity payload keys, command/entity identity, positive sequence, and immutable payload hash.
2. Same command ID + same hash returns the existing receipt. Same command ID + different hash is a terminal identity conflict. A second command claiming an occupied device sequence is rejected durably.
3. Insert the receipt as `queued` in the same transaction that accepts its inbox item. A unique-sequence collision must not be interpreted as a retry.
4. A processor may apply sequence N only after every declared predecessor receipt exists and is `applied`. If a predecessor has not arrived or is still queued, return `deferred`, leave both inbox item and receipt queued, and do not write a failed receipt.
5. If any predecessor is `conflict`, `rejected`, or `blocked`, mark the descendant `blocked` with the causal predecessor ID. Propagate this state to descendants deterministically.
6. Apply the operation and change receipt to `applied` atomically. For invoice posting, the same transaction must validate basis, insert movements, transition invoice status, and persist the idempotent result. No intermediate applied receipt is allowed.
7. For valuation mismatch, persist a durable `conflict` receipt and conflict detail while leaving invoice status and stock ledger unchanged.

### Ordering and product-basis checks

A per-device sequence proves only the order of operations from that device; it is not a global order across devices. The product basis remains the concurrency guard. Under stable product row locks, compare the observed stock-journal checkpoint with movements committed after that checkpoint. Every intervening movement must be represented by an applied, declared predecessor affecting that product. A movement from another device that is not a declared predecessor is a conflict, even if its business date appears earlier. Never use `issued_at`, `occurred_at`, `created_at`, or client clocks to infer dependency order.

Manual stock adjustments and invoice-post intents must share the same per-device sequence namespace. Legacy manual commands without a sequence may be applied for compatibility, but they cannot be claimed as verified predecessors by a new invoice-post intent. A legacy invoice without a basis must follow a separately approved policy; it must not silently bypass validation.

### Direct posting RPC closure

The current authenticated `public.post_invoice(uuid)` path calls the unguarded `private.post_invoice_core(uuid)`. The final migration must not merely add a new safe inbox branch. It must route every stock-affecting invoice post through one guarded core that requires a validated receipt/intent. Either replace the public RPC contract with a command/receipt-based signature or revoke authenticated execution on the legacy signature after verifying all app callers have migrated. The private core must independently enforce the guard so that another definer function cannot call it as a bypass.

### Deployment and test gate

This protocol is not ready for a migration until the following are available together: schema and constraints; receipt intake; inbox dispatcher and deferred counter; dependency blocker; guarded posting core; legacy RPC privilege change; client transport allowlist; local acknowledgement/conflict projection; backup compatibility; and regression tests for duplicate, sequence collision, delayed predecessor, predecessor conflict, cross-device intervening movement, all four invoice kinds, multi-product locking, and retry after transaction success.

**Corrective note — client wire sequence:** an intermediate client commit briefly added `device_sequence` to manual stock-command payloads. Staging inspection showed the current strict stock-command allowlist rejects that extra key. The client serializer was therefore reverted to send the established payload unchanged; the durable sequence remains local metadata only. The regression test now asserts that no unsupported field is sent. No staging schema, function, grant, or data was changed. The previous “Client wire-sequence checkpoint” above describes that intermediate state and is superseded by this corrective note.


## Invoice posting guard hardening — transaction-scoped capability (design only, 2026-12-18)

The follow-up read-only audit found a second bypass beyond the legacy RPC: authenticated managers have table-level UPDATE on `public.invoices`, and the current invoice trigger accepts a draft transition to either `draft` or `posted`. Therefore protecting only the RPC or inbox dispatcher is insufficient.

### Do not use a custom GUC as the posting authorization

The existing trigger uses custom settings for cancellation/settlement exceptions. A custom PostgreSQL setting such as `app.allow_invoice_post=on` is not a secure capability by itself: an authenticated SQL client can set a custom GUC in its own session. The new posting guard must not trust a caller-settable GUC, request header, role label, or client-supplied boolean.

### Protected transaction authorization record

Use a private authorization record that authenticated clients cannot insert, update, or delete:

- Private table keyed by `(transaction_id, invoice_id, purpose)`, with transaction ID obtained server-side via `txid_current()` (or the supported full transaction-ID equivalent), and purpose constrained to invoice posting.
- Revoke all table privileges from `PUBLIC`, `anon`, and `authenticated`; do not expose an RPC that can create arbitrary authorization rows.
- Only the new guarded posting core, owned by the trusted migration/function owner, may insert the record.
- The invoice mutation trigger, executing with narrowly scoped definer rights, checks that the matching authorization record exists for the current transaction and invoice when `OLD.status='draft' AND NEW.status='posted'`.
- The guarded core inserts the capability row immediately before the status update and deletes it immediately after. Both operations and the invoice update are in one transaction; rollback removes all of them. A transaction ID collision/reuse is not possible within the active transaction, and stale rows must be prevented by same-transaction cleanup plus a defensive cleanup policy.
- No other function may mint this capability. Audit all SECURITY DEFINER functions and grants that can reach the private table.

Alternative implementations are acceptable only if they provide the same unforgeable property under the authenticated role and are tested with a direct SQL attempt to spoof authorization.

### Core/RPC replacement contract

1. Introduce a new private guarded core with explicit invoice ID and receipt/command ID arguments. It must load and lock the receipt, validate actor/store/device, immutable hash, sequence, predecessor state, stock basis, and invoice draft state before posting.
2. The core itself must require a matching queued receipt and perform the complete atomic operation: stock movements, invoice status transition under the protected capability, receipt result/status, and audit log.
3. Remove or revoke authenticated execution on the old `private.post_invoice_core(uuid)` signature. Do not retain an overload that can post without a receipt.
4. Replace `public.post_invoice(uuid)` with a safe command-based contract only if a remaining direct online caller is intentionally supported. Otherwise revoke authenticated execution and migrate every client to inbox/receipt processing. A compatibility wrapper must never call an unguarded core.
5. The inbox processor must not mark an intent applied until the guarded core commits. Missing predecessors are deferred using a non-terminal return, not SQLSTATE `55000`; terminal predecessor failure blocks descendants durably.

### Direct table updates and other invoice paths

- Keep ordinary draft editing through the current manager RLS policy, but reject every unauthorized draft-to-posted transition in the trigger.
- The existing broad table-level UPDATE grant means column-level revokes alone will not solve the issue. Prefer reducing the table grant to the minimum draft-editable columns, but retain the trigger as the authoritative invariant.
- The trigger must continue to protect posted/partially-paid/settled immutability and existing cancellation/settlement flows; test these paths separately so the new guard does not break payment settlement or reversals.
- Audit every SECURITY DEFINER function that updates `invoices.status`, every public RPC wrapper, and every sync path. The current invoice draft sync core explicitly inserts/updates draft fields and must never be permitted to set status.
- A direct REST/PostgREST PATCH that sets status='posted' must fail even for owner/admin/manager. A direct call to the old private core must fail. A call to any old public RPC must not bypass the receipt.

### Deployment order and rollback safety

Deploy the database guard before enabling any client intent creation. In one reviewed migration set: create receipt/capability schema and indexes; add guarded functions; update inbox dispatch/deferred accounting; update trigger; revoke old function grants; adjust table grants; then add database regression tests. Keep the client intent entity disabled until all server checks and privilege assertions pass. Migration rollback must not reopen an unguarded posting path; prefer a forward-fix rollback strategy that keeps the old public post RPC revoked until a safe implementation is restored.

### Required adversarial tests

- Authenticated manager sets `app.allow_invoice_post=on` and attempts direct status PATCH: denied.
- Authenticated manager inserts into the private capability table: denied.
- Authenticated manager directly calls old private core: denied or fails receipt validation.
- Old public RPC cannot post without a valid receipt.
- Guarded core posts all four invoice kinds with exactly one receipt and correct stock movements.
- Same command/hash retry is idempotent; same command with different hash and duplicate device sequence are rejected.
- Missing predecessor remains queued/deferred; terminal predecessor conflict blocks descendants.
- Concurrent cross-device movement after captured basis creates a durable conflict and leaves invoice + ledger unchanged.
- Posted invoice settlement, cancellation/reversal, and draft edits retain their intended behavior.

No database object, grant, function, or data was changed as part of this design update.


### Extension: all privileged invoice status transitions (not posting only)

The follow-up trigger audit confirmed that the current trigger also trusts custom `app.allow_invoice_cancel` and `app.allow_invoice_settlement` GUCs. These can be set by a caller with a direct SQL session as `authenticated`, and authenticated managers have invoice UPDATE privilege under the manager RLS policy. Whether a normal app user can set arbitrary custom GUCs through the Supabase/PostgREST path has not yet been demonstrated; this must be tested before treating cancellation/settlement as a confirmed app-level exploit. The trigger's reliance on a caller-settable GUC is nevertheless a security-hardening issue.

The preferred protected capability mechanism should cover every privileged transition currently relying on these flags, with separate purposes (at least `invoice_post`, `invoice_cancel`, `invoice_settlement`). The cancellation core may mint its capability only after validating payment reversals, return constraints, stock reversals, and cancellation reason; settlement may mint only after recalculating the state from actual cleared payment/check allocations. A client-settable GUC must never grant the transition. Keep draft-only edits independent of these capabilities, and test that forged GUC values do not change posted invoice status.

The staging ACL audit also found authenticated EXECUTE on several private SECURITY DEFINER functions, including the legacy posting core, cancellation core, settlement recalculator, and payment core. The migration must review each function's intended caller and minimize direct private EXECUTE grants, exposing only narrow public wrappers where required. Add an authenticated PostgREST integration test to establish whether a client can set either custom GUC and attempt a status-only PATCH. Do not revoke a function until every legitimate caller path is migrated and tested.


## Cross-device projection safety checkpoint

The first durable-sequence implementation orders provisional operations relative to one another, but it does not yet establish a valid total order between those operations and server movements. In particular, appending all server movements before all provisional movements can show a plausible but incorrect weighted-average cost when another device posts after the local device captured its stock basis.

The next projection implementation must use each provisional operation's per-product server checkpoint, not its timestamp:

1. Every locally provisional stock operation must carry, for each affected product, the highest server stock-movement revision observed in the same IndexedDB snapshot used to create the operation. For invoice intents this is already represented by `stock_basis.products[].base_stock_revision`; manual stock commands still need equivalent immutable local metadata captured atomically with their durable sequence.
2. For a given product, a server movement at or below an operation's base revision is part of that operation's observed baseline. It must remain before the provisional operation in the projection.
3. A server movement newer than the operation's base revision is not automatically safe to place before or after it. Unless the protocol can prove it is a declared, already-applied predecessor, the product projection must become unavailable/needs-reconciliation. Do not silently sort by server revision, device sequence, timestamp, or arrival order across devices.
4. A later local operation may have a newer base revision because an earlier local operation has already synchronized. Evaluate the checkpoint per operation, not just once per product. Preserve same-device sequence order among still-provisional operations.
5. When a matching server movement replaces a local invoice projection, remove the local duplicate as today. The remaining pending operations must still be checked against their own checkpoints.
6. Legacy provisional records without a trustworthy checkpoint cannot be mixed into a sequenced projection. They require a safe sync-first/reconciliation path; never invent a checkpoint from the current server state after the fact.

The first safe implementation is intentionally conservative: detect a post-checkpoint server movement and fail closed for that product. A later enhancement may allow it only when the server receipt/dependency protocol proves it is a declared predecessor. This avoids presenting a misleading stock quantity or valuation while the full server-side receipt protocol is still being built.

Required tests before enabling the guard in the UI:

- server movement revision equal to the captured base is accepted as baseline;
- server movement revision greater than the captured base causes a product-scoped reconciliation result;
- two local operations with increasing base revisions and increasing device sequences are evaluated independently;
- a synchronized local invoice movement is not double-counted, and later local operations remain valid only if their checkpoint includes it;
- missing/invalid checkpoint metadata fails closed;
- no local projection path silently converts a reconciliation condition into zero stock or a successful valuation.

This checkpoint is a design clarification only. No posting flow is enabled, no sync allowlist is widened, and no Supabase schema or migration is changed by this note.


## Revision watermark clarification — 2026-12-18

The staging migration audit verified the exact meaning of the revision copied into local records:

- `private.capture_sync_change()` assigns `sync_changes.revision` from the database sequence `private.sync_event_seq`.
- This is a monotonically increasing global sync-event sequence, not a dedicated per-product stock counter and not the row's `payload.revision`.
- The pull API returns that event revision as `change.revision`; `prepareRemoteChanges` stores it as local `serverRevision`.
- Because the stock-basis snapshot filters to `stock_movements` for the affected product before taking the maximum, the maximum event revision among those rows is a valid per-product **observed watermark**. Gaps caused by invoices, products, or other entities are expected and do not invalidate the watermark.
- A movement committed later receives a larger global event revision. If it is for the same product and is newer than the captured watermark, the conservative client projection correctly requires reconciliation.

This does not make the client checkpoint a server-enforced posting capability. It is only an observed watermark for local projection and future guarded posting validation. The server receipt protocol must still lock the product and validate every later movement and its declared predecessor identity atomically. No dedicated stock revision column is currently required merely to represent this watermark, but a future server protocol may add one if it provides stronger guarantees or simpler validation.
