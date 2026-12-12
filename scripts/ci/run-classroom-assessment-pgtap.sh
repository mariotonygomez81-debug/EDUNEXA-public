#!/usr/bin/env bash
set -euo pipefail

: "${SUPABASE_DB_URL:?SUPABASE_DB_URL must point to the disposable local Supabase database}"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

psql "$SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 \
  -f scripts/fixtures/edunexa-foundation-ci.sql

applied=0
while IFS= read -r migration || [[ -n "$migration" ]]; do
  case "$migration" in
    ""|\#*) continue ;;
  esac

  if [[ ! -f "$migration" ]]; then
    echo "Missing migration in replay manifest: $migration" >&2
    exit 1
  fi

  if [[ "$migration" == "supabase/migrations/20261121233000_classroom_term_gradebook.sql" ]]; then
    psql "$SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 \
      -f scripts/fixtures/edunexa-ci-demo-seed.sql
  fi

  psql "$SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 -f "$migration"
  applied=$((applied + 1))
done < scripts/ci/edunexa-migration-order.txt

if [[ "$applied" -ne 251 ]]; then
  echo "Expected 251 ordered migrations, applied $applied" >&2
  exit 1
fi

if [[ "${EDUNEXA_SKIP_PGTAP:-false}" == "true" ]]; then
  echo "PASS: 251 ordered migrations replayed for isolated browser E2E (pgTAP run in separate job)."
  exit 0
fi

psql "$SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 \
  -c "CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;"

tap_output="$(mktemp)"
trap 'rm -f "$tap_output"' EXIT
psql "$SUPABASE_DB_URL" -X -q -A -t -v ON_ERROR_STOP=1 \
  -f supabase/tests/database/classroom_assignment_assessment_sync.test.sql \
  | tee "$tap_output"

if grep -q '^not ok ' "$tap_output"; then
  echo "pgTAP reported failed assertions" >&2
  exit 1
fi

passed="$(grep -c '^ok [0-9]' "$tap_output" || true)"
if [[ "$passed" -ne 29 ]] || ! grep -Fxq '1..29' "$tap_output"; then
  echo "Expected 29 pgTAP assertions; observed $passed" >&2
  exit 1
fi

echo "PASS: 251 ordered migrations replayed and all 29 pgTAP assertions passed."
