#!/usr/bin/env bash
# Says which checks a branch needs, from the files it changed, as lines such as
# backend=true. `make check` and .github/workflows/check.yml both follow it.
#
#   needed-checks.sh        for this branch
#   needed-checks.sh all    every check
#   needed-checks.sh -      for the files named on stdin, one on each line
#
# A file that isn't listed here needs every check, so forgetting one is only
# slow. When a test starts to read a file from another folder, add it here, and
# to that job's sparse-checkout in the workflow, where the test fails until then.
set -euo pipefail
cd "$(dirname "$0")/.."

backend=false website=false browser=false screenshots=false
all() { backend=true website=true browser=true screenshots=true; }

case "${1:-}" in
  all) files="" ;;
  -) files="$(cat)" ;;
  *) files="$(./scripts/changed-files.sh)" || files="" ;;
esac
# Nothing changed, such as on main itself, or nothing to compare with.
[[ -n "$files" ]] || all

while IFS= read -r file; do
  # In these patterns, * matches slashes too.
  case "$file" in
    "") ;;
    # A release gets every check, since what it holds came in on many branches.
    docs/releases/[0-9]*) all ;;
    # Checked by `make lint-repo`, which always runs, or by nothing.
    docs/* | self-host/* | README.md | CLAUDE.md | LICENSE | NOTICE | Dockerfile | dev.env | .github/CODEOWNERS | .github/workflows/release.yml) ;;

    # The website runs the same compiled analysis, on the same examples.
    backend/internal/analysis/*) backend=true website=true browser=true ;;
    # What isn't built into the server.
    backend/*_test.go | backend/*/testdata/*) backend=true ;;
    backend/*) backend=true browser=true ;;

    # A Go test reads the latest config version from it.
    website/src/charts/upgrade.ts) all ;;
    website/*.test.ts | website/*.test.tsx) website=true ;;
    website/*) website=true browser=true screenshots=true ;;

    e2e/*) browser=true screenshots=true ;;
    # A Go test reads it. What's compiled from it is in backend/ and website/.
    analysis/*) backend=true ;;
    compose.yaml) backend=true browser=true ;;
    *) all ;;
  esac
done <<<"$files"

echo "backend=$backend"
echo "website=$website"
echo "browser=$browser"
echo "screenshots=$screenshots"
