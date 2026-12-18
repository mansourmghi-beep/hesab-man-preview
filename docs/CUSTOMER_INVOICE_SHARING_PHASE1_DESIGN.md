# Customer Invoice Sharing — Phase 1 Design

Status: **design only; not implemented or deployed**

Branch: `hesab-man-21-invoice-sharing-design`

## Scope

Phase 1 adds a shareable, read-only web view for an already-posted **sales invoice**. The app creates one revocable, hard-to-guess link for that invoice. The owner can copy/share the link (initially using the phone's native share/SMS flow). The customer opens a simple, read-only invoice page directly in a browser: no account, sign-up, password, or one-time code. The link is not bound to a phone number; anyone who has the link can view that one invoice. This phase does not send SMS automatically and does not include online payment, pre-invoices, customer accounts/credit, or changes to accounting, stock, invoice numbering, or payment posting.

The feature is deliberately separate from the accounting core. It must not be required for creating, posting, printing, syncing, or backing up invoices.

## Hosting approach (no custom domain required)

Keep the public viewer as a small static page on a free static-hosting subdomain (Cloudflare Pages is a candidate; an existing GitHub Pages deployment may also be evaluated). The public URL base must be configuration-driven so hosting can be changed without changing invoice records or tokens.

Use a server-side endpoint (candidate: Supabase Edge Function) to resolve a share token and return a strictly allowlisted invoice view model. Do **not** expose accounting tables directly to the `anon` role and do not put a service-role/secret key in browser code.

No paid domain, paid hosting, new production Supabase project, or production deployment is part of this design task. Free-plan quotas and provider terms must be rechecked immediately before launch; free tiers have changing usage limits and are not an availability guarantee.

## Link and data security

- Generate a cryptographically random, high-entropy bearer token (at least 256 bits); never derive it from invoice number, customer phone, invoice ID, or sequential identifiers.
- Persist only a cryptographic hash of the token, not the raw token. Show the raw token only once when creating/copying the URL.
- Store the share record in a non-exposed/private schema, associated with store and invoice IDs, creator, creation time, optional expiry, and revocation time.
- Resolve tokens server-side. Return only explicitly approved customer-facing fields: store display name/contact details approved by the owner, invoice number/date, line descriptions, quantities, customer-facing unit prices, discounts, totals, and payment status if approved.
- Never return internal cost, margin/profit, stock valuation, internal notes, sync metadata, device IDs, auth identifiers, customer phone, or other customers' data.
- Use constant-time hash comparison where applicable, rate-limit token resolution, avoid logging raw tokens, and return a generic not-found response for invalid/revoked/expired tokens.
- Allow the owner to revoke a link. Expiry is optional and should be configurable; do not silently expire links without a product decision.
- A link is a bearer credential: anyone who receives or forwards it can view that invoice until it expires or is revoked. The UI must explain this when generating the link.
- No OTP, SMS verification, customer login, or phone-number binding in Phase 1 by deliberate product decision: keep access friction low. Clearly tell the owner when creating the link that anyone who receives/forwards it can view the invoice. The random token limits guessing; it does not prevent forwarding.

## Eligibility and consistency

- Only a successfully posted/finalized sales invoice can be shared in Phase 1. Drafts, purchase invoices, returns, and cancelled invoices are not eligible.
- Sharing requires the invoice to be synchronized to the server. Offline invoice creation remains supported; link creation stays unavailable until synchronization succeeds.
- The link must resolve to the exact invoice/store pair. It must never accept an invoice ID supplied by the browser as authority.
- Define whether the viewer displays a snapshot captured at share time or the latest approved state of the same invoice before implementation. Prefer a versioned, immutable customer-facing snapshot for auditability; if invoice edits are allowed after posting, require an explicit new share version or revoke/reissue rather than silently changing what the customer sees.
- Link creation must be idempotent for a deliberate reuse action, while still allowing the owner to revoke and issue a replacement token.

## UX placement

Add a small **Share invoice link** action to the sales-invoice detail/actions area, not to the general invoice creation flow. The action should:
1. Check that the invoice is posted and synchronized.
2. Request link creation from the authenticated server endpoint.
3. Display the resulting URL with Copy and native Share actions.
4. On mobile, allow the operating system share sheet to send it by SMS or a supported messenger. SMS charges are the user's carrier charges; this feature itself does not send SMS.
5. Show link status and offer Revoke.

The Windows UI should provide Copy link; the user may then send it through an available messaging app or service. Do not promise automatic SMS from Windows. The public page should present the invoice as a clean, mobile-friendly table with item description, quantity, unit price, discount, line total, and invoice total.

## Future phases (not in Phase 1)

- Optional display of the owner's approved bank card number and account-holder name on the invoice page for customer-initiated card-to-card transfer. This is informational only: it does not verify payment. The owner must independently check the bank transaction before marking anything paid; do not collect card details from the customer.
- Pre-invoice creation and customer approval.
- Payment provider integration and verified payment callbacks.
- Admin review/confirmation and conversion of a pre-invoice into a posted sales invoice.
- Automated SMS provider integration, delivery status, and associated costs.

Payment confirmation must be verified server-to-server with the provider. A browser redirect or screenshot is never proof of payment. Payment must not silently post an invoice or mutate stock without the existing accounting transition rules.

## Required tests before release

- A token only resolves its one intended invoice and store.
- Random/invalid, expired, and revoked tokens reveal no invoice data.
- No path exposes internal cost, profit, phone numbers, notes, or sync fields.
- Cross-store and guessed invoice-ID attempts fail.
- Revoke takes effect immediately.
- Repeated create/copy operations do not create unintended duplicate active links.
- Only posted sales invoices can be shared; draft, purchase, return, and cancelled invoices are rejected.
- Offline invoice cannot be shared until server sync is confirmed.
- Public viewer works without a customer account, password, or OTP and is read-only; the link grants access to anyone who holds it.
- Automated tests cover endpoint authorization, token hashing, rate limiting, and the customer-facing field allowlist.

## Rollout boundary

This document is preparatory only. Do not create tables/migrations, deploy Edge Functions, configure a public host, change DNS, expose Data API tables, or enable customer-facing links until the accounting/sync safety work is complete and the owner explicitly approves the launch configuration.
