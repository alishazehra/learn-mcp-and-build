#!/usr/bin/env bash
# Enforces the text-checkable boundaries in ARCHITECTURE.md.
#
# What this cannot catch: dynamic imports, a driver re-exported through another
# module, runtime behaviour, SQL passed as data, or whether a rule is the right
# rule. It is a guard against a careless change, not a proof of correctness.
set -u

cd "$(dirname "$0")/.." || { echo "FAIL: cannot enter the step folder"; exit 1; }
[ -d src ] || { echo "FAIL: src is missing"; exit 1; }

status=0

# grep exit 1 means "no matches", which is fine; exit 2 is a real search error
# and must fail the check instead of passing it silently.
search() {
  local pattern="$1" dir="${2:-src}"
  local output
  output=$(grep -rnE "$pattern" "$dir" --include='*.ts' 2>&1)
  local code=$?
  if [ "$code" -eq 2 ]; then
    echo "FAIL: search failed for pattern: $pattern" >&2
    echo "$output" >&2
    exit 1
  fi
  printf '%s' "$output"
}

violations() {
  local rule="$1" pattern="$2" allowed="${3:-}" dir="${4:-src}"
  local found
  found=$(search "$pattern" "$dir")
  if [ -n "$allowed" ] && [ -n "$found" ]; then
    found=$(printf '%s\n' "$found" | grep -vE "$allowed" || true)
  fi
  if [ -n "$found" ]; then
    echo "FAIL: $rule"
    printf '%s\n' "$found" | sed 's/^/  /'
    status=1
  else
    echo "PASS: $rule"
  fi
}

# Rule 1: the database driver lives behind src/db/ only.
violations "database driver imported outside src/db/" \
  'from ["'"'"'](pg|@neondatabase/serverless)["'"'"']|require\(["'"'"'](pg|@neondatabase/serverless)["'"'"']\)' \
  '^src/db/'

# Rule 1: the tenant is set, and transactions opened, in one helper only.
violations "set_config outside src/db/index.ts" 'set_config\(' '^src/db/index\.ts:'
violations "transaction control outside src/db/index.ts" 'query\(["'"'"'](BEGIN|COMMIT|ROLLBACK)["'"'"']\)' '^src/db/index\.ts:'

# Rule 2: widgets never reach into the database layer.
violations "widget imports the database layer" 'from ["'"'"']\.\./db' '' 'src/widgets'

# Rule 3: Durable Object names come only from the tenant helpers.
violations "idFromName outside src/user-state.ts" 'idFromName\(' '^src/(user-state|company-usage)\.ts:'
bad_do_names=$(search 'idFromName\(' src/user-state.ts | grep -vE 'idFromName\(userStateName\(' || true)
if [ -n "$bad_do_names" ]; then
  echo "FAIL: user-state.ts builds a Durable Object name without userStateName()"
  printf '%s\n' "$bad_do_names" | sed 's/^/  /'
  status=1
else
  echo "PASS: Durable Object names are built with userStateName()"
fi
bad_usage_names=$(search 'idFromName\(' src/company-usage.ts | grep -vE 'idFromName\(companyUsageName\(' || true)
if [ -n "$bad_usage_names" ]; then
  echo "FAIL: company-usage.ts builds a Durable Object name without companyUsageName()"
  printf '%s\n' "$bad_usage_names" | sed 's/^/  /'
  status=1
else
  echo "PASS: company usage object names are built with companyUsageName()"
fi

# Rule 4: company-prefixed keys come only from the tenant helpers.
violations "company-prefixed storage key outside the tenant helpers" \
  '["'"'"'`]org:' '^src/(tenant|user-state-core)\.ts:'

# Rule 5: no company or user override in a tool input schema.
violations "tool input accepts a company or user override" \
  '\b(orgId|org_id|userId|user_id)\b' 'org_id_or_name' 'src/tenant-inputs.ts'

if [ "$status" -ne 0 ]; then
  echo "Architecture check FAILED"
  exit 1
fi
echo "Architecture check PASSED"
