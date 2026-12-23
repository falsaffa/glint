#!/usr/bin/env bash
# Guards the end-to-end tests: refuses skipped tests, and lists existing files in
# e2e/ that differ from main other than by added lines. See docs/specs/20261223075200-end-to-end-tests.md.
set -euo pipefail
cd "$(dirname "$0")/.."

if grep -rnE '\.(only|skip|fixme|fail)\(' e2e --exclude-dir=node_modules --include='*.spec.ts'; then
  echo "End-to-end tests can't be skipped, marked as failing, or run on their own." >&2
  exit 1
fi

base="$(git merge-base main HEAD)"
changed="$(git diff --no-renames --diff-filter=a --numstat "$base" -- e2e ':!e2e/package-lock.json' | awk '$2 != "0" { print "  " $3 ($2 == "-" ? " (replaced or removed)" : " (" $2 " lines changed or removed)") }')"
if [[ -n "$changed" ]]; then
  echo
  echo "This branch changes existing end-to-end tests. Each needs a reason:"
  echo "$changed"
fi
