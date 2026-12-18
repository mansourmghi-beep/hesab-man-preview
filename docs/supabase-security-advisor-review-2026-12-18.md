# Supabase security advisor review — 2026-12-18

## Scope

Read-only review of the isolated Hesab Man staging project `zffbutoezsekpjuofgol`. No schema, grants, functions, policies, or data were changed. Daruyar was not accessed.

## Migration history checkpoint

The staging migration registry currently ends with:

- `20261217105437_phone_to_windows_print_bridge`
- `20261217105541_harden_print_job_membership_checks`

The two later client-side stock-basis changes and the new audit documents are not database migrations. There is no stock receipt or guarded invoice-status migration applied.

## Security advisor findings

The Supabase security advisor returned:

### A. Six authenticated-callable SECURITY DEFINER functions (WARN)

The flagged functions are:

1. `public.claim_invoice_print_job`
2. `public.enqueue_invoice_print_job`
3. `public.finish_invoice_print_job`
4. `public.start_invoice_print_job`
5. `public.reverse_invoice_payment_idempotent`
6. `public.transition_check_idempotent`

Source review confirmed all six explicitly reject a missing `auth.uid()`. The print functions additionally verify store membership and/or that the target Windows device belongs to the caller, plus claim-token and job-state constraints. The payment reversal and check transition functions validate store role, bind idempotency records to the actor and payload, and delegate to their respective private cores.

**Disposition:** these are intentional RPC entry points, not automatically vulnerabilities. Do not blanket-revoke them just to silence lint. Keep their EXECUTE grant restricted to `authenticated` (not `anon` or `PUBLIC`), retain `search_path = ''`, schema-qualify all objects, and keep the authorization checks. Add negative API tests for cross-store, wrong-device, wrong-role, replay-mismatch, and missing-auth calls. Re-evaluate the advisor after those tests.

### B. Three RLS-enabled tables without policies (INFO)

- `private.check_transition_requests`: RLS on; ACL is postgres-only; no policies.
- `private.payment_reversal_requests`: RLS on; ACL is postgres-only; no policies.
- `public.device_sync_deliveries`: RLS on; ACL is postgres and service_role only; no policies.

The inspected ACLs show no direct `authenticated` or `anon` table access. The first two are private idempotency/audit stores; the third is service-role-only delivery bookkeeping.

**Disposition:** the absence of policies is intentional for the currently observed access model. Do not add broad policies. Keep direct client grants absent and ensure every access occurs through narrowly scoped trusted functions. Add privilege assertions to the migration tests.

### C. Leaked password protection disabled (WARN)

Supabase Auth reports compromised-password checking is disabled. This is an Auth configuration hardening item, not an invoice-ledger migration. It should be reviewed and enabled in staging before production account rollout, after checking compatibility with existing user passwords and sign-in flows.

## Migration implementation constraints

The eventual guarded invoice migration must be a coordinated, reviewed migration set, not a series of isolated grant changes:

1. Create private stock-operation receipt and protected transaction-capability structures.
2. Add the guarded posting core and receipt intake/processing path.
3. Enforce that invoice status transitions (post, cancel, settlement) require trusted transaction authorization; do not rely solely on caller-settable custom GUC flags.
4. Preserve draft editing and legitimate payment, check, cancellation, correction, and reversal flows.
5. Close authenticated execution on legacy private posting core and ensure old public RPC cannot bypass the receipt protocol.
6. Review every authenticated-callable SECURITY DEFINER function individually; preserve legitimate narrow public wrappers.
7. Assert table privileges, function EXECUTE privileges, RLS status, and policy expectations.
8. Add database regression tests and authenticated PostgREST integration tests.
9. Run Supabase security/performance advisors and review every remaining warning.
10. Keep the client stock intent entity disabled until the server protocol passes all gates.

## Test matrix required before any staging apply

- Authenticated manager cannot directly PATCH a draft invoice to `posted`.
- Old `public.post_invoice(uuid)` and direct private core cannot bypass the guarded receipt protocol.
- Authenticated caller cannot insert, update, or delete protected capability/receipt rows directly.
- A caller-supplied custom `app.allow_invoice_post`, `app.allow_invoice_cancel`, or `app.allow_invoice_settlement` value does not authorize a status transition.
- Normal draft edits remain available to authorized roles.
- Legitimate posting, cancellation, settlement, payment reversal, and check settlement continue to work through approved RPCs.
- Every exposed SECURITY DEFINER RPC rejects missing authentication and cross-store/device access.
- Retry with same idempotency key and payload is safe; changed payload is rejected.
- Failed stock-basis or predecessor validation leaves invoice and stock ledger unchanged.
- All four invoice kinds are covered.

## Tooling / deployment gate

The Supabase CLI was not available in the prior working container check. Per Supabase's current guidance, migration files must be created with `supabase migration new <name>`; do not invent a timestamped migration filename. Therefore this checkpoint intentionally adds documentation only. Do not apply DDL through MCP until the migration workflow and rollback strategy are ready and the exact SQL has been reviewed.


## Critical migration-source completeness finding

A direct comparison of the staging migration registry with the work-branch tree found:

- Staging database migration registry: **69 applied migration records**.
- Repository `supabase/migrations/` directory on this branch: **11 SQL migration files**.
- The 11 tracked files cover only selected late changes (staff sync, check/payment idempotency, print bridge, etc.). They do not include the full baseline and the majority of migrations represented in the staging registry.

**Impact:** this repository branch cannot currently recreate the staging schema from an empty Supabase project using its checked-in migration directory. A new migration added on top of this incomplete history would not be a reproducible clean-install path. It also makes review/rollback harder because much of the active database contract exists only in the live staging database and migration registry, not as version-controlled SQL source in this repo.

**Required action before guarded invoice migration:** recover/export the complete canonical migration SQL history from the trusted source, compare it against the current staging schema, and place the ordered baseline into version control without re-applying it to the existing staging project. Then verify a clean disposable database can replay the full history. Do not fabricate missing migrations from current schema alone, and do not reset or alter the existing staging database to solve this gap.

The Supabase CLI was not available in the prior working container check, so the exact supported recovery/export workflow still needs to be established. This is now a separate release blocker alongside the posting bypass closure.
