#!/usr/bin/env bash
set -euo pipefail
trap 'rc=$?; echo "PostgREST test aborted near line ${BASH_LINENO[0]} (exit $rc)" >&2; exit "$rc"' ERR

eval "$(supabase status -o env)"
: "${API_URL:?API_URL missing from supabase status}"
: "${ANON_KEY:?ANON_KEY missing from supabase status}"
: "${SERVICE_ROLE_KEY:?SERVICE_ROLE_KEY missing from supabase status}"
: "${DB_URL:?DB_URL missing from supabase status}"

TEST_EMAIL="invoice-api-test@example.com"
TEST_PASSWORD="LocalOnly-Api-Test-2026!"
ADMIN_JSON=$(jq -n --arg email "$TEST_EMAIL" --arg password "$TEST_PASSWORD" '{email:$email,password:$password,email_confirm:true}')
USER_JSON=$(curl -fsS "$API_URL/auth/v1/admin/users" \
  -H "apikey: $SERVICE_ROLE_KEY" \
  -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" \
  -d "$ADMIN_JSON")
if ! USER_ID=$(printf '%s' "$USER_JSON" | jq -er '.id'); then
  echo "Local GoTrue admin user creation returned no user id:"
  printf '%s\n' "$USER_JSON"
  exit 1
fi

psql "$DB_URL" -v ON_ERROR_STOP=1 -v user_id="$USER_ID" -f supabase/tests/invoice_postgrest_fixtures.sql

echo "Requesting local GoTrue password token from $API_URL"
if TOKEN_STATUS=$(curl -sS --connect-timeout 5 --max-time 20 -o /tmp/invoice-api-token.json -w '%{http_code}' "$API_URL/auth/v1/token?grant_type=password" \
  -H "apikey: $ANON_KEY" -H "Content-Type: application/json" \
  -d "$(jq -n --arg email "$TEST_EMAIL" --arg password "$TEST_PASSWORD" '{email:$email,password:$password}')" 2>/tmp/invoice-api-curl-error.txt); then
  :
else
  TOKEN_CURL_EXIT=$?
  echo "Local GoTrue password sign-in request could not complete (curl exit $TOKEN_CURL_EXIT):"
  cat /tmp/invoice-api-curl-error.txt
  echo "API_URL=$API_URL"
  exit 1
fi
echo "Local GoTrue token endpoint returned HTTP $TOKEN_STATUS"
if [[ "$TOKEN_STATUS" != "200" ]]; then
  echo "Local GoTrue password sign-in failed with HTTP $TOKEN_STATUS:"
  cat /tmp/invoice-api-token.json
  exit 1
fi
TOKEN_JSON=$(cat /tmp/invoice-api-token.json)
if ! ACCESS_TOKEN=$(printf '%s' "$TOKEN_JSON" | jq -er '.access_token'); then
  echo "Local GoTrue returned HTTP 200 but no usable access_token:"
  cat /tmp/invoice-api-token.json
  exit 1
fi
AUTH_HEADERS=(-H "apikey: $ANON_KEY" -H "Authorization: Bearer $ACCESS_TOKEN" -H "Content-Type: application/json")
echo "Authenticated token parsed successfully"

rpc_post() {
  local name="$1" payload="$2" output="/tmp/invoice-api-rpc.json" status
  if status=$(curl -sS --connect-timeout 5 --max-time 20 -o "$output" -w '%{http_code}' "$API_URL/rest/v1/rpc/$name" \
    "${AUTH_HEADERS[@]}" -d "$payload" 2>/tmp/invoice-api-rpc-curl-error.txt); then
    :
  else
    local curl_exit=$?
    echo "Authenticated RPC $name transport failed (curl exit $curl_exit):" >&2
    cat /tmp/invoice-api-rpc-curl-error.txt >&2
    echo "API_URL=$API_URL" >&2
    exit 1
  fi
  echo "Authenticated RPC $name returned HTTP $status" >&2
  if [[ "$status" -lt 200 || "$status" -ge 300 ]]; then
    echo "Authenticated RPC $name failed with HTTP $status:" >&2
    cat "$output" >&2
    exit 1
  fi
  cat "$output"
}

# Direct table mutation must be denied even to the store owner.
DIRECT_STATUS=$(curl -sS -o /tmp/direct-invoice-patch.json -w '%{http_code}' \
  -X PATCH "$API_URL/rest/v1/invoices?id=eq.11111111-1111-4111-8111-111111111111" \
  "${AUTH_HEADERS[@]}" -H "Prefer: return=representation" -d '{"status":"posted"}')
echo "Direct invoice PATCH returned HTTP $DIRECT_STATUS"
cat /tmp/direct-invoice-patch.json
if [[ "$DIRECT_STATUS" -lt 400 ]]; then
  echo "Direct invoice status PATCH unexpectedly succeeded: $DIRECT_STATUS"
  cat /tmp/direct-invoice-patch.json
  exit 1
fi

# Confirm the rejected direct PATCH left the draft unchanged and inspect the
# active trigger implementation before testing the trusted RPC path.
echo "Invoice state after rejected direct PATCH:"
psql "$DB_URL" -v ON_ERROR_STOP=1 -c "select id,status from public.invoices where id='11111111-1111-4111-8111-111111111111';"
echo "Active invoice mutation trigger definition markers:"
psql "$DB_URL" -v ON_ERROR_STOP=1 -c "select position('invoice_status_transition_requires_trusted_core' in pg_get_functiondef('private.guard_invoice_mutation()'::regprocedure)) as trusted_core_guard, position('invalid_invoice_status_transition' in pg_get_functiondef('private.guard_invoice_mutation()'::regprocedure)) as legacy_guard;"

# Public RPC must post through the protected core.
echo "Testing post_invoice RPC"
rpc_post post_invoice '{"p_invoice_id":"11111111-1111-4111-8111-111111111111"}' >/tmp/post-invoice.json

# Payment and reversal must remain functional through their public RPC wrappers.
echo "Testing payment and reversal RPCs"
rpc_post post_invoice '{"p_invoice_id":"22222222-2222-4222-8222-222222222222"}' >/dev/null
PAYMENT_ID=$(rpc_post record_invoice_payment '{"p_invoice_id":"22222222-2222-4222-8222-222222222222","p_kind":"receipt","p_method":"cash","p_amount_toman":200,"p_is_cleared":true}' | tr -d '"')
rpc_post reverse_invoice_payment "$(jq -n --arg id "$PAYMENT_ID" '{p_payment_id:$id,p_reason:"local PostgREST API test"}')" >/dev/null

# Cancellation must also remain functional through its public RPC wrapper.
echo "Testing cancellation RPCs"
rpc_post post_invoice '{"p_invoice_id":"33333333-3333-4333-8333-333333333333"}' >/dev/null
rpc_post cancel_unpaid_posted_invoice '{"p_invoice_id":"33333333-3333-4333-8333-333333333333","p_reason":"local PostgREST API test"}' >/dev/null

echo "Authenticated PostgREST invoice mutation tests passed."
