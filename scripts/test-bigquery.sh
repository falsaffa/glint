#!/usr/bin/env bash
# Tests Glint against the real BigQuery, with the service account key attached
# to an item in 1Password. The key is only ever in memory. The tests keep a
# dataset named glint_tests in the key's project, and change nothing else.
set -euo pipefail
cd "$(dirname "$0")/.."

item="gcp-full-access-secret-key"
file="$(op item get "$item" --vault Glint --format json |
  node -e 'console.log(JSON.parse(require("fs").readFileSync(0, "utf8")).files[0].id)')"
GLINT_TEST_BIGQUERY_KEY="$(op read "op://Glint/$item/$file")"
export GLINT_TEST_BIGQUERY_KEY
cd backend
go test -count=1 -run Live "$@" ./internal/source/bigquery ./internal/connections
