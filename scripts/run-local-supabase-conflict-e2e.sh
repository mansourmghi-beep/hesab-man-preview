#!/usr/bin/env bash
set -euo pipefail

: "${SUPABASE_DB_URL:?Set the GitHub Actions secret HESAB_MAN_STAGING_DB_URL (staging database connection URL)}"
: "${LOCAL_DATABASE_URL:?Set LOCAL_DATABASE_URL to the disposable local PostgreSQL service}"

PG_TOOLS_IMAGE="${PG_TOOLS_IMAGE:-postgres:17}"
SCHEMA_DUMP="${RUNNER_TEMP:-/tmp}/hesab-man-schema-only.dump"

# Custom-format, schema-only dump: this exports definitions only, never table rows.
docker run --rm --network host "$PG_TOOLS_IMAGE" \
  sh -lc 'pg_dump "$1" --format=custom --schema-only --no-owner --schema=public --schema=private --schema=extensions' sh "$SUPABASE_DB_URL" \
  > "$SCHEMA_DUMP"

# Fail closed if pg_dump produced an empty or unreadable archive.
docker run --rm --network host -v "$SCHEMA_DUMP:/tmp/schema.dump:ro" "$PG_TOOLS_IMAGE" \
  pg_restore --list /tmp/schema.dump > "${RUNNER_TEMP:-/tmp}/hesab-man-schema-archive.list"
test -s "${RUNNER_TEMP:-/tmp}/hesab-man-schema-archive.list"

# Create only the local test roles. No SQL below this point connects to Supabase.
docker run -i --rm --network host "$PG_TOOLS_IMAGE" psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END;
$roles$;
SQL

# The stock PostgreSQL service creates public by default; remove it so the archive can recreate it.
docker run --rm --network host "$PG_TOOLS_IMAGE" psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -c 'DROP SCHEMA public CASCADE;'

# Restore pre-data first (schemas, types, tables, functions). Foreign keys and triggers are
# post-data objects, so Supabase Auth stubs can be installed safely between these phases.
docker run --rm --network host -v "$SCHEMA_DUMP:/tmp/schema.dump:ro" "$PG_TOOLS_IMAGE" \
  pg_restore --section=pre-data --no-owner --no-acl --dbname="$LOCAL_DATABASE_URL" /tmp/schema.dump

docker run -i --rm --network host "$PG_TOOLS_IMAGE" psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql STABLE
AS $fn$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
$fn$;

CREATE OR REPLACE FUNCTION auth.role()
RETURNS text
LANGUAGE sql STABLE
AS $fn$
  SELECT NULLIF(current_setting('request.jwt.claim.role', true), '')
$fn$;

CREATE OR REPLACE FUNCTION auth.jwt()
RETURNS jsonb
LANGUAGE sql STABLE
AS $fn$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$fn$;

GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
SQL

# Restore constraints, indexes, triggers, and other post-data objects after auth.users exists.
docker run --rm --network host -v "$SCHEMA_DUMP:/tmp/schema.dump:ro" "$PG_TOOLS_IMAGE" \
  pg_restore --section=post-data --no-owner --no-acl --dbname="$LOCAL_DATABASE_URL" /tmp/schema.dump

# pg_dump --no-acl intentionally omits Supabase's platform default grants.
# Recreate only the API-schema/function grants needed by authenticated RPC callers in this local harness.
docker run --rm --network host "$PG_TOOLS_IMAGE" psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -c 'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role; GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated, service_role; GRANT USAGE ON SCHEMA private TO authenticated, service_role; GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA private TO authenticated, service_role;'

# Build two synthetic device submissions, then process them concurrently against one row.
docker run --rm --network host -v "$GITHUB_WORKSPACE/supabase/tests/local_sync_conflict_setup.sql:/tmp/setup.sql:ro" "$PG_TOOLS_IMAGE" \
  psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 -f /tmp/setup.sql

INBOX_A="$(docker run --rm --network host "$PG_TOOLS_IMAGE" psql "$LOCAL_DATABASE_URL" -At -v ON_ERROR_STOP=1 -c "select id from public.sync_inbox where device_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc' and entity_id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'")"
INBOX_B="$(docker run --rm --network host "$PG_TOOLS_IMAGE" psql "$LOCAL_DATABASE_URL" -At -v ON_ERROR_STOP=1 -c "select id from public.sync_inbox where device_id='dddddddd-dddd-4ddd-8ddd-dddddddddddd' and entity_id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'")"

test -n "$INBOX_A"
test -n "$INBOX_B"

docker run --rm --network host "$PG_TOOLS_IMAGE" psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -c "SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',false); SELECT set_config('request.jwt.claim.role','authenticated',false); SELECT public.process_sync_inbox('$INBOX_A');" \
  > "${RUNNER_TEMP:-/tmp}/device-a-process.log" 2>&1 &
PID_A=$!

docker run --rm --network host "$PG_TOOLS_IMAGE" psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -c "SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',false); SELECT set_config('request.jwt.claim.role','authenticated',false); SELECT public.process_sync_inbox('$INBOX_B');" \
  > "${RUNNER_TEMP:-/tmp}/device-b-process.log" 2>&1 &
PID_B=$!

STATUS_A=0
STATUS_B=0
wait "$PID_A" || STATUS_A=$?
wait "$PID_B" || STATUS_B=$?
cat "${RUNNER_TEMP:-/tmp}/device-a-process.log"
cat "${RUNNER_TEMP:-/tmp}/device-b-process.log"
if [[ "$STATUS_A" -ne 0 || "$STATUS_B" -ne 0 ]]; then
  echo "At least one concurrent inbox processor failed." >&2
  exit 1
fi

docker run --rm --network host -v "$GITHUB_WORKSPACE/supabase/tests/local_sync_conflict_assert.sql:/tmp/assert.sql:ro" "$PG_TOOLS_IMAGE" \
  psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 -f /tmp/assert.sql

echo "Schema-only local two-device PostgreSQL conflict test passed."
