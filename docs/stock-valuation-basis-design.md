# Stock valuation basis and cross-device offline ordering

## Status

Design checkpoint only. No schema migration, database write, production change, or merge is included in this document.

## Problem

The stock journal's server revision records arrival order. A device can create an invoice offline using a stock valuation that becomes stale before that invoice reaches the server. Reordering the local display cannot repair the accounting result because the posted invoice item already contains a cost snapshot.

## Required invariant

A stock-affecting invoice may be posted only if the stock basis used to calculate every affected product line is still valid at the server's serialized posting point. A mismatch must leave the invoice draft and all existing ledger rows unchanged and create an explicit, reviewable conflict. Never silently recalculate a historical sale's cost at sync time.

## Proposed contract

1. At local invoice creation, capture a per-product basis token for each affected product. The token must identify the latest server stock-journal revision observed by that device, plus a deterministic chain of preceding local stock-affecting command IDs for that product.
2. Persist this basis in first-class typed fields (not in user notes, SKU, display names, or timestamps). Include it in the offline backup envelope and the invoice sync payload.
3. Preserve predecessor order for multiple offline invoices on one device. The server may validate a later invoice only after all declared predecessors are applied; a predecessor conflict blocks descendants.
4. In the same transaction that posts the invoice, lock affected product rows in stable product-ID order, compare the submitted basis with the current stock-journal revision, and validate the predecessor chain. A mismatch records a conflict and leaves the invoice unposted.
5. Apply this validation to all stock-affecting invoice kinds, not only sales. Purchases and returns also change the valuation basis and can be misordered relative to a sale.
6. Do not use device wall-clock time, invoice issue date, or sync arrival time as a substitute for the basis token.
7. Keep stock movements append-only. Resolution must be an explicit accounting action; never rewrite or delete prior movements.

## Required regression scenarios

- Offline phone sale, online laptop purchase, then phone sync: conflict; no wrong COGS posted.
- Offline phone purchase, online laptop sale, then phone sync: conflict; no retroactive reorder.
- Two sequential offline sales on one device: first applies, second validates against the first predecessor and applies once.
- Two sequential offline purchases followed by a sale: dependency chain applies in order and valuation matches the local calculation.
- No intervening stock changes: invoice posts normally.
- Retry of an already applied command: idempotent, no duplicate stock movement.
- Conflict on a predecessor: descendants remain blocked and no partial posting occurs.
- Backup/restore to another device preserves basis and predecessor metadata.

## Implementation boundary

The current invoice draft sync RPC has a strict payload allowlist and the invoice item schema has no stock-basis fields. Therefore, a correct implementation requires coordinated schema, sync payload, local repository, backup/restore, server posting, and UI conflict-state changes. A server-only comparison against the current average cost is insufficient: it misses ordering errors involving offline purchases and can create false conflicts due to legitimate rounding and predecessor movements.
