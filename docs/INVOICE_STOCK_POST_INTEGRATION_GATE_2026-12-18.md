# Invoice stock-post integration gate — 2026-12-18

Status: source-level integration review; no application code or database changes made.

Branch: `hesab-man-21-offline-foundation`
Reviewed commit before this report: `65284c0baee5286142dc5158e79b87b9b458f62f`

## Confirmed current call path

`apps/shared/invoice-service.js::postInvoiceDraft` currently:

1. Loads the local invoice and invoice items.
2. Checks available stock for sale and purchase-return invoices.
3. Sets `localMetadata.locallyPosted=true` using `updateLocalEntityMetadata`.
4. When online, synchronizes ordinary entities and calls legacy `supabase.rpc('post_invoice', {p_invoice_id})`.
5. Synchronizes again and returns `posted`.

It does not call `captureAndSaveStockPostIntent`.

## Existing prepared protocol pieces

`apps/shared/offline-repository.js` already exports `captureAndSaveStockPostIntent`. It atomically:

- snapshots local entities, sync commands and the device sequence counter;
- requires a local draft and its invoice items;
- captures product-scoped stock watermarks and predecessor IDs;
- allocates the durable device sequence;
- persists a `stock_post_intents` command;
- writes `stockPostCommandId`, `stockBasis`, `stockSequence`, and `locallyPosted` to invoice local metadata.

`apps/shared/stock-post-intent.js` defines the immutable intent envelope.

## Confirmed transport gap

`apps/shared/supabase-sync.js` currently excludes `stock_post_intents` from `SUPPORTED_ENTITIES`. Its generic serializer therefore cannot send the intent through the existing inbox contract. `SYNCABLE_COMMAND_TABLES` in `offline-repository.js` likewise excludes it, although the intent is stored directly in the sync command outbox rather than as a normal local entity.

The existing inbox result handler only understands generic sync-inbox statuses (applied/conflict/rejected/queued); it does not yet reconcile receipt-specific deferred/blocked states or product-scoped stock reconciliation.

## Critical safety finding

The local invoice posting path currently sets `locallyPosted` before the server posting RPC succeeds. That flag drives provisional inventory in `stock-service.js`. If the RPC fails after this local flag is written, the local projection can continue to show the invoice's stock effect while the server has not posted it. A retry also skips the initial local stock-check block because `locallyPosted` is already true.

This is not safe to fix by simply calling `captureAndSaveStockPostIntent` before the old RPC: until the server receipt processor exists, doing so would create an unsupported outbox command while the legacy RPC can still mutate stock independently.

## Required coordinated implementation

1. Introduce the receipt schema and server-side intake/processor for both manual stock commands and invoice post intents.
2. Ensure receipt, invoice status transition, stock movements and audit record commit atomically.
3. Add inbox intake/acknowledgement for `stock_post_intents`, including deferred, applied, conflict, rejected and blocked outcomes.
4. Add client transport and durable receipt-state reconciliation; do not mark a receipt applied before server commit.
5. Connect `postInvoiceDraft` to atomically capture the intent and use the new receipt path; remove the legacy stock-mutating call for this local-draft path only after the new server route is available.
6. Coordinate the manual stock RPC wrappers and legacy pending-command compatibility cutover.
7. Test retry after network failure, duplicate payload, changed payload under same command ID, delayed predecessors, two-device contention, all invoice kinds, cancellation and accounting regressions.

## Release boundary

No Supabase migration, RPC, grant, trigger, schema or data changes were made. No production changes were made. The existing draft PR remains unmerged.