# Stock Receipt Processor Behavioral Test Contract

Status: test contract only. This document does not claim that the receipt processor is implemented.

The receipt table and sync-inbox envelope are foundations only. Stock commands remain held from both legacy inbox processors. Do not re-enable either legacy stock path while implementing this contract.

## Required receipt state machine

A receipt is accepted into `queued` only after authenticating the actor, verifying store membership and device ownership, validating the operation payload, validating its immutable hash, and validating the product-scoped stock basis. A queued receipt may make exactly one transition to `applied`, `conflict`, `rejected`, or `blocked`. Terminal receipts are immutable.

Receipt arrival order is not execution order. The processor must resolve explicit predecessor dependencies and per-device sequence gaps. A later receipt can be durably accepted before an earlier receipt arrives, but must not mutate stock until every required predecessor has a successful terminal application.

## Mandatory disposable-database behavioral tests

| Scenario | Setup / action | Required assertion |
|---|---|---|
| In-order chain | Submit sequences 1, 2, 3 with explicit predecessor links | Each applies once in dependency order; final stock equals the three operations |
| Out-of-order arrival | Submit 1, then 3, then 2; 3 depends on 2 and 2 depends on 1 | 3 stays queued/deferred until 2 applies; eventual order is 1, 2, 3 |
| Missing predecessor | Submit sequence 2 while sequence 1 is absent | 2 remains queued/deferred; no stock movement or acknowledgement as applied |
| Predecessor conflict | Make sequence 1 conflict, with 2 depending on 1 and 3 depending on 2 | 2 and 3 become blocked (or remain explicitly deferred with a terminal dependency failure); neither changes stock |
| Exact retry | Resubmit identical command ID, sequence, payload and basis | One canonical receipt and at most one stock effect |
| Identity reuse | Reuse command ID with changed payload/hash/basis or sequence | Reject as idempotency mismatch; existing receipt and stock remain unchanged |
| Sequence collision | Different command ID reuses the same store/device sequence | Reject; neither receipt overwrites the other |
| Stale stock basis | Submit a basis whose product watermark is older than a server movement not represented in predecessors | Conflict/reconciliation required; no silent application |
| Unknown/future watermark | Submit basis ahead of server-known revision | Defer or reject with explicit reconciliation reason; never assume the future revision exists |
| Cross-product isolation | Submit commands for distinct products with independent chains | Each chain progresses independently; locks are acquired in stable product-ID order for multi-product operations |
| Atomic invoice post | Force a failure after invoice status mutation but before all stock movements are written | Transaction rolls back invoice transition, all movements and receipt terminalization |
| Atomic invoice cancel | Force failure during cancellation stock reversal | Invoice status, all reversal movements and receipt status all roll back |
| Manual stock validation | Try zero/negative/overflow quantity, invalid action, wrong store/product, invalid cost and malformed payload | Rejected before any stock effect |
| Unauthorized actor/device | Wrong store member, unowned device, disabled device, anonymous actor | No receipt is accepted and no stock effect occurs |
| Concurrent workers | Two workers claim the same chain and two different chains for one product | No double apply; product locks serialize conflicting effects; unrelated products may progress |
| Terminal immutability | Attempt to edit result/error/status or delete an applied/conflict/rejected/blocked receipt | Database rejects every mutation |
| Inbox acknowledgement | Process receipt then retry inbox delivery / acknowledgement | Stable result returned; no duplicate movement; client can safely advance cursor |
| Backup/recovery | Restore pending local commands and replay them | Original command IDs, device sequences, basis and predecessor links survive; no duplicate stock effect |

## Processor invariants

1. Receipt insertion, stock mutation, invoice transition (where applicable), audit event, and terminal receipt result commit in one transaction.
2. A receipt is never marked `applied` before all business effects commit.
3. No stock mutation path bypasses the receipt protocol: public manual stock RPCs, invoice post/cancel paths, single-item inbox processing, batch inbox processing, and any internal sync retry route must be accounted for.
4. A missing predecessor is not equivalent to a harmless gap. It remains pending until resolved or explicitly failed.
5. A failed predecessor prevents dependent descendants from applying.
6. Product basis checks are scoped per affected product and compare against authoritative server revisions, not client timestamps.
7. Multi-product locks use deterministic sorted order to reduce deadlocks.
8. The processor is idempotent under retry, worker crash, and acknowledgement loss.
9. Legacy inbox stock rows remain visible and recoverable; they must not be silently discarded or passed through the old batch core.
10. Every rejection, conflict, deferral and block has a stable machine-readable reason suitable for client reconciliation.

## Required test implementation order

1. Add isolated SQL fixtures and test helpers for receipt insertion, claiming, and terminalization.
2. Implement and test receipt intake/idempotency and authorization without applying stock.
3. Implement dependency resolution and out-of-order deferral.
4. Implement one-operation manual stock application atomically with receipt terminalization.
5. Route invoice post and cancellation through the same receipt/locking boundary.
6. Replace both legacy inbox holds with receipt intake/processing and stable acknowledgements.
7. Add concurrency, rollback injection, retry, and backup/replay tests.
8. Run the complete clean-room migration replay and accounting regression suite.

## Release gate

Do not enable the new processor, apply migrations to the staging Supabase project, merge the draft PR, or connect production until all mandatory tests pass and the live staging catalog/security boundary has been independently re-audited. Clean-room CI success is not evidence that migrations were applied to the live staging project.
