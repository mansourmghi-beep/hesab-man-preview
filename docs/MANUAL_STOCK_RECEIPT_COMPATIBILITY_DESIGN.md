# Manual stock RPC compatibility and receipt migration design

Status: design only — no schema, RPC, grant, trigger, or database changes.
Target branch: `hesab-man-21-offline-foundation`.
Date: 2026-12-18.

## 1. Scope

This document maps the three currently exposed manual-stock entry points to the common server-authoritative receipt protocol:

- `public.set_opening_stock(store, product, quantity, unit_cost_toman, device, idempotency_key, notes)`
- `public.adjust_stock(store, product, direction, quantity, unit_cost_toman, device, idempotency_key, notes)`
- `public.apply_offline_stock_batch(store, device, commands[])`

It also maps the existing `stock_commands` sync-inbox envelope. The goal is to preserve the existing user-facing opening-stock and adjustment workflows while ensuring that no manual stock operation can bypass the same predecessor chain used by invoice posting.

This is not authorization to implement or apply a migration.

## 2. Current client/server contract

### Direct opening-stock and adjustment RPCs

The direct RPC wrappers currently delegate to private SECURITY DEFINER cores. The cores validate the authenticated actor, store role, registered device ownership, quantity precision/range, idempotency, and product existence; they lock the product row and write a stock movement plus audit log.

Opening stock:
- action: `opening`
- movement type: `opening`
- source type: `manual_opening`
- quantity delta: positive
- unit cost: required, non-negative
- notes: optional, max 1000 characters
- business rule: opening stock is rejected if any stock movement already exists for that product.

Adjustment:
- `in` maps to action `adjustment_in`, positive quantity delta, explicit non-negative unit cost.
- `out` maps to action `adjustment_out`, negative quantity delta, cost calculated from current stock value/quantity; client must not supply a cost.
- notes/reason: required, max 1000 characters.
- stock-out rejects insufficient quantity or missing/invalid cost history.

### Offline batch and sync inbox

The offline batch accepts 1–100 commands with exact keys:
`action, product_id, quantity, unit_cost_toman, idempotency_key, notes`.
The inbox's `stock_commands` entity is an insert with base revision zero and entity ID equal to the idempotency key. Its payload currently contains:
`id, store_id, action, product_id, quantity`, with optional `unit_cost_toman` and `notes`.

The inbox processor validates that payload and then calls the legacy batch core for a one-command batch. This is idempotent for duplicate delivery, but it does not persist a shared receipt or link the command to earlier invoice/manual operations.

The local repository already allocates a durable per-store/per-device `stockSequence` for newly saved manual stock commands, stores it on both the queued command and local entity, and captures a per-product observed stock watermark in local metadata. The current sync serializer intentionally omits that sequence from the legacy `stock_commands` payload because the server allowlist does not yet accept it.

## 3. Canonical mapping to the receipt envelope

The new receipt intake should normalize all three entry points into one canonical `manual_stock` operation. The envelope should contain:

- protocol version;
- store ID, device ID, authenticated actor ID;
- command ID (same stable UUID as the existing idempotency key);
- positive device sequence;
- operation kind `manual_stock`;
- canonical action and payload;
- affected product ID (exactly one for manual stock);
- product basis: observed base stock watermark plus ordered predecessor invoice IDs and predecessor manual-stock command IDs;
- canonical payload hash computed by the server from normalized fields, not accepted from the client as authoritative.

Canonical action mapping:

| Existing operation | Canonical action | Stock effect | Required fields |
|---|---|---|---|
| `set_opening_stock` | `opening` | positive quantity | product, quantity, unit cost, optional notes |
| `adjust_stock(direction='in')` | `adjustment_in` | positive quantity | product, quantity, unit cost, required notes |
| `adjust_stock(direction='out')` | `adjustment_out` | negative quantity | product, quantity, required notes; cost is server-calculated |
| `apply_offline_stock_batch` opening item | `opening` | positive quantity | same opening validation |
| `apply_offline_stock_batch` adjustment item | `adjustment_in/out` | signed by action | same adjustment validation |

The sequence and basis belong in the receipt envelope, not in the old stock movement payload. The server must validate the sequence against the registered device and the unique receipt constraints. It must not infer order from `created_at`, wall-clock time, invoice date, or batch array index.

The exact JSON field names remain subject to the canonical envelope specification. The server must reject unknown keys and must not silently ignore sequence/basis metadata.

## 4. Compatibility strategy for public RPCs

Do not leave the existing wrappers calling the legacy cores after receipt processing is enabled. That would preserve a bypass around the common predecessor chain.

Recommended transition:

1. Introduce the receipt intake and processor in a coordinated release, initially behind a server-side protocol/version gate.
2. Keep the existing RPC names and argument signatures temporarily, but change their trusted implementation to normalize arguments into a receipt envelope and call the common intake/processing path. This preserves client call sites while removing the direct movement-write path.
3. For the direct opening/adjustment RPCs, require the caller to supply the locally allocated sequence and basis through a versioned overload or a new versioned RPC. Do not invent a sequence on the server: a server-assigned arrival sequence would not preserve offline device order.
4. For `apply_offline_stock_batch`, preserve batch size and per-command outcomes, but process each command as an independent receipt in the supplied device sequence. A batch is transport grouping only; it is not an ordering primitive. Each command must retain its own idempotency key and result.
5. After all supported clients have switched and queued legacy commands have been reconciled, revoke authenticated execution of any old overload that still reaches a legacy stock core.
6. Retain private legacy cores only if the receipt processor needs them internally; revoke all client execution and ensure no other public SECURITY DEFINER wrapper can call them outside the guarded processor.

A wrapper may return the existing `movement_id/status/quantity_delta/unit_cost_toman` shape for an applied receipt to minimize UI changes. For a queued/deferred receipt it must return a clearly distinct queued status and receipt ID; it must never return `recorded` before the stock movement transaction commits. For conflict/rejected/blocked, return a stable machine-readable code and receipt state. Exact response compatibility must be verified against all current callers before migration.

## 5. Existing queued-command migration and rollout safety

This is the most sensitive compatibility issue.

Some already-created local commands may have a durable `stockSequence`; older queued commands or restored backups may lack it. Some stock commands may already exist in `sync_inbox` under the old payload contract. The rollout must not silently drop, reorder, renumber, or reinterpret these operations.

Required preflight:
- inventory local pending commands by entity type, store, device, command ID, and presence/validity of `stockSequence`;
- inventory server inbox rows in queued/applied/conflict/rejected states for `stock_commands`;
- identify whether any already-applied command has no durable receipt equivalent;
- verify backup/restore preserves command ID, sequence, basis, and pending state.

Policy:
- New protocol clients must not send a legacy command with missing sequence as if it were a new receipt.
- Do not fabricate sequence values for legacy commands on the server.
- If a legacy pending command has no sequence, stop and require reconciliation while preserving the original command and local stock projection; do not mark it applied or discard it.
- If an old inbox command has already been applied, create a migration/audit linkage only if the original command identity and exact movement can be proven. Otherwise retain it as historical legacy state and establish a clearly defined server watermark boundary before accepting new receipts.
- A device must not start a new receipt sequence from zero after restore or reinstall. Existing device counter and unresolved command metadata must be preserved.
- Do not revoke old RPC execution until the supported clients and all known pending inbox work have a safe transition path. During a coordinated cutover, old and new mutation paths must not be concurrently usable for the same store/device.

## 6. Server-side validation and stock semantics

The common processor must reuse the current business validation, not weaken it:

- opening stock remains one-time per product;
- adjustment-in requires explicit unit cost;
- adjustment-out calculates cost on the server from the authoritative ledger and rejects insufficient stock or invalid valuation history;
- store role and registered device ownership are checked again at processing time;
- command ID and payload hash retries return the same receipt result;
- same command ID with a changed payload is rejected;
- same device sequence with a different command is a durable conflict;
- product row locks are acquired in stable UUID order (one product for manual stock);
- the server verifies every stock movement newer than the declared basis is accounted for by applied predecessors;
- receipt, movement, audit record, and terminal result are committed atomically.

A deferred predecessor is not a rejection. A missing predecessor keeps the receipt queued. A predecessor that conflicts, is rejected, or is blocked causes dependent receipts to become blocked with a stable reason.

## 7. Required test matrix for manual-stock compatibility

### Functional parity
- opening stock via direct RPC, offline batch, and sync inbox creates the same movement type, source type, quantity and unit cost;
- duplicate opening command returns the same receipt and movement ID;
- second distinct opening command for a product with prior movement is rejected;
- adjustment-in stores the supplied cost and positive delta;
- adjustment-out calculates cost on the server and stores negative delta;
- insufficient stock, missing cost history, invalid precision and invalid notes retain existing error semantics;
- batch of multiple commands preserves one outcome per command and does not let a failed item corrupt successful unrelated items.

### Ordering and concurrency
- manual command sequence 1 followed by invoice intent sequence 2 applies in order;
- invoice intent sequence 1 followed by manual command sequence 2 applies in order;
- manual command arriving before its predecessor remains queued, then applies after predecessor;
- predecessor conflict blocks descendants;
- two devices adjusting the same product concurrently serialize and one stale basis conflicts safely;
- a cross-device movement after the captured watermark causes conflict unless it is an explicit, applied predecessor.

### Security and bypass closure
- direct REST access to stock movement tables cannot create movements;
- authenticated calls to every legacy private core are denied;
- all public wrapper overloads route through receipt intake;
- forged custom GUC values do not authorize any stock or invoice transition;
- authenticated cannot insert/update/delete receipt or transaction-capability rows;
- catalog inventory confirms no unexpected authenticated EXECUTE grant or alternate SECURITY DEFINER path.

### Regression
- payment, checks, invoice settlement, cancellation, supplier balance and inventory valuation remain unchanged;
- existing offline UI continues to show pending local movement without falsely marking it server-applied;
- backup/restore and two-tab sequence allocation retain their guarantees;
- old pending commands are preserved and visibly reconciled rather than silently discarded.

## 8. Implementation gates

1. Complete a live disposable-staging catalog inventory of functions, ACLs, triggers, RLS and policies.
2. Finalize canonical envelope and response contract for direct RPC and batch callers.
3. Add a preflight report for legacy pending commands and inbox rows.
4. Implement receipt intake, state machine and manual-stock processor in a reviewed migration.
5. Route all public manual-stock wrappers through that processor in the same coordinated release.
6. Update sync inbox staging/acknowledgement and client serialization to carry sequence/basis.
7. Test all functional, concurrency, security, migration and accounting cases above.
8. Only then enable invoice stock-post intents and run two authenticated-device end-to-end tests.

No schema, RPC, grant, trigger, or database changes are made by this design. Do not merge or deploy this work until the release gates and explicit user approval are satisfied.
