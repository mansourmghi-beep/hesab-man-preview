# Read-only staging catalog audit — 2026-12-18

Status: observation only. No SQL writes, migrations, grants, schema changes, or data changes were performed.

## Target verification

Supabase project lookup confirmed:
- project name: `hesab-man-test`
- project ref: `zffbutoezsekpjuofgol`
- region: `eu-central-1`
- status: `ACTIVE_HEALTHY`
- linked Supabase account: `Hesab Man 21`

This is the intended isolated Hesab-man test project, not either Daruyar project.

## Migration drift

The live `supabase_migrations.schema_migrations` listing ends at:
- `20261217105437_phone_to_windows_print_bridge`
- `20261217105541_harden_print_job_membership_checks`

The current Git branch `hesab-man-21-offline-foundation` contains four later migrations:
- `20261218113000_guard_invoice_status_transitions_with_transaction_capabilities.sql`
- `20261218120000_revoke_direct_invoice_settlement_recalc.sql`
- `20261218121500_route_invoice_mutations_through_public_rpcs.sql`
- `20261218133000_serialize_invoice_cancellation_stock_locks.sql`

These four migrations are not recorded as applied in the live test project. This is a material staging drift and explains why the live catalog still reflects older security behavior. Do not treat source-branch security fixes or clean-room CI replay as evidence that they are deployed to the staging project.

## Confirmed live security findings

### Invoice status and settlement bypass

The live trigger function `private.guard_invoice_mutation()` still authorizes transitions using caller-settable transaction settings:
- `app.allow_invoice_cancel`
- `app.allow_invoice_settlement`

The same trigger permits draft-to-posted when the new status is `posted`. The live `private.post_invoice_core(uuid)` is SECURITY DEFINER and its ACL includes `authenticated=X`; `has_function_privilege('authenticated', ... 'EXECUTE')` is true. The public `post_invoice(uuid)` wrapper also remains callable.

The live catalog additionally shows authenticated EXECUTE on these private SECURITY DEFINER routines:
- `private.cancel_unpaid_posted_invoice_core(uuid,text)`
- `private.recalculate_invoice_settlement(uuid)`
- `private.record_invoice_payment_core(...)`
- `private.reverse_invoice_payment_core(uuid,text)`
- `private.create_check_core(...)`
- `private.transition_check_core(...)`

This is broader direct access than the intended public-wrapper-only architecture. Each routine must be reviewed against its public wrapper and transaction-capability requirements before revocation. Do not indiscriminately revoke helper routines that are intentionally called by RLS or public wrappers without a dependency plan.

### Manual stock mutation routes

The live public functions are callable by authenticated:
- `public.set_opening_stock(...)`
- `public.adjust_stock(...)`
- `public.apply_offline_stock_batch(...)`

They delegate to private SECURITY DEFINER cores. The private stock cores themselves currently have owner-only ACLs, which is correct, but the public wrappers still write movements through the legacy stock cores without a common receipt/predecessor chain.

The live sync inbox processor also accepts the old `stock_commands` envelope and calls `private.apply_offline_stock_batch_core` directly. It validates the legacy payload allowlist but has no durable shared receipt sequence/basis chain.

### Table access and RLS observations

- RLS is enabled on `public.stock_movements`.
- Its table ACL grants `authenticated` SELECT only (not INSERT/UPDATE/DELETE); this limits direct REST table writes.
- The visible stock movement insert policy does not by itself grant INSERT privilege. The effective table ACL is the controlling additional permission.
- The append-only trigger rejects UPDATE and DELETE.
- Therefore the observed manual-stock mutation bypass is through authenticated RPC wrappers and sync-inbox processing, not a direct authenticated table INSERT grant.

### Invoice table access

- RLS is enabled on `public.invoices`.
- Authenticated managers have table UPDATE privilege under `invoices_manager_update`.
- The live mutation trigger is therefore a critical security boundary; its current GUC-based authorization is not a secure capability because callers can set custom GUC values.

## Implications and required next steps

1. Resolve the staging migration drift first. Confirm why the four 18 December migrations are not recorded as applied. Do not silently apply them as part of this audit.
2. Review their exact SQL as one coordinated release, especially trigger behavior and function grants, before asking for approval to apply them to the isolated staging project.
3. Re-run the read-only catalog inventory after the approved migration and verify:
   - invoice status trigger checks an unforgeable transaction-scoped capability;
   - authenticated cannot execute internal posting/cancellation/settlement cores directly;
   - direct REST status patch cannot post or cancel invoices;
   - cancellation still locks affected products in stable order;
   - payment/check paths remain callable through intended public wrappers only.
4. Only after the baseline invoice-security migration drift is resolved should the common stock receipt protocol be implemented.
5. The manual stock RPCs and inbox stock branch must then be routed through the common receipt processor. Legacy wrappers must not remain a parallel bypass.
6. Continue to keep all changes isolated from production and Daruyar. No production migration or merge is authorized by this audit.

## CI context

The branch's accounting core workflow for commit `2821ce66a2582d22262604e9556f96a74b6179c9` completed successfully. The clean-room migration replay workflow for the same commit was still in progress at the time of this audit. A clean-room replay validates source migrations from scratch; it does not apply them to the live Supabase project.
