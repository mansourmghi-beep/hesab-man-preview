# Invoice Transition Migration Review — 2026-12-18

## Scope

Read-only review of the four invoice-security migrations on
`hesab-man-21-offline-foundation` against the live `hesab-man-test`
catalog and the disposable clean-room test suite.

Reviewed migrations:

- `20261218113000_guard_invoice_status_transitions_with_transaction_capabilities.sql`
- `20261218120000_revoke_direct_invoice_settlement_recalc.sql`
- `20261218121500_route_invoice_mutations_through_public_rpcs.sql`
- `20261218133000_serialize_invoice_cancellation_stock_locks.sql`

## Findings

1. **Transaction-scoped capabilities:** The migration creates a private,
   non-client-writable capability table. Trusted financial cores mint a
   capability for the exact transaction, invoice, and transition purpose;
   the invoice trigger consumes it once. The trigger references the table
   with the schema-qualified name `private.invoice_transition_capabilities`.
   Caller-settable GUCs are no longer the authorization boundary.

2. **Settlement recalculation:** Revoking authenticated execution of
   `private.recalculate_invoice_settlement(uuid)` is consistent with the
   current call graph: trusted SECURITY DEFINER payment-reversal and
   check-transition cores invoke it internally. Direct authenticated
   invocation is not a supported API.

3. **Invoice RPC wrappers:** The migration replaces the public invoice
   mutation wrappers with SECURITY DEFINER wrappers using an empty search
   path and schema-qualified private core calls, then revokes direct
   authenticated execution of the private invoice cores and grants the
   public wrappers to authenticated. The disposable PostgREST test is part
   of the clean-room workflow and checks the public API boundary.

4. **Cancellation stock locks:** The migration inserts a stable,
   product-id-ordered row-lock pass before the cancellation validation loop.
   The SQL regression test checks that these locks precede stock validation
   and exercises post/cancel stock reversal.

## Test evidence

The clean-room migration workflow on code commit
`2821ce66a2582d22262604e9556f96a74b6179c9` completed successfully
(run `50364263821`). Its workflow replays all migrations on a disposable
local Supabase database, executes
`supabase/tests/invoice_transition_capabilities.sql`, and runs
`supabase/tests/invoice_postgrest_api.sh`.

The capability SQL test exercises legitimate invoice posting, cancellation,
and payment settlement; rejects direct status changes even when the caller
sets the former GUC flags; and checks that authenticated users cannot call
the private invoice mutation cores or settlement recalculation directly.
It also verifies cancellation lock placement and stock/cost reversal totals.

## Live staging status

The linked Supabase project was confirmed as `hesab-man-test`
(project ref `zffbutoezsekpjuofgol`). Its migration history still ends at
`20261217105541_harden_print_job_membership_checks`. None of the four
reviewed migrations has been applied to live staging.

No SQL writes, DDL, grants, schema changes, or data changes were made to
Supabase during this review. Production and Daruyar were not accessed.

## Remaining work before claiming offline stock safety

These invoice migrations do **not** close the separate stock-mutation
bypasses found in the staging audit:

- `public.set_opening_stock`
- `public.adjust_stock`
- `public.apply_offline_stock_batch`
- the legacy `stock_commands` sync-inbox path

Those paths still need a shared server-authoritative receipt/predecessor
protocol (or a reviewed compatibility/revocation plan). Therefore passing
the invoice transition tests must not be interpreted as proof that concurrent
offline stock mutations from multiple devices are safe.

The check mutation cores `private.create_check_core` and
`private.transition_check_core` remain separately callable by the
authenticated database role in the current live catalog and enforce their
own store-role checks. Their exposure should remain in the broader API
surface review; they are not revoked by these four invoice migrations.

## Decision

No blocking defect was found in the four invoice migrations during this
source and test review. This is not authorization to apply them. Live staging
application remains gated on explicit user approval, and production remains
out of scope.
