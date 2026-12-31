#!/usr/bin/env bash
# Runs the checks that this branch needs, at the same time where they don't
# disturb each other. With "all", runs every check. What each one printed is in
# .check/. GitHub runs the same ones, each on a computer of its own: see
# .github/workflows/check.yml.
set -euo pipefail
cd "$(dirname "$0")/.."

# These take a moment, and list what whoever reviews the branch should know.
make --no-print-directory check-repo

needed="$(./scripts/needed-checks.sh "$@")"
needs() { grep -qx "$1=true" <<<"$needed"; }
skipped="$(sed -n 's/=false$//p' <<<"$needed" | paste -sd ' ' -)"
if [[ -n "$skipped" ]]; then
  echo "Not needed for what this branch changes: $skipped. make check-all runs them too."
fi

mkdir -p .check
pids=()
names=()
# Each check gets its own process group, so that stopping this stops all it started.
set -m
stop() {
  trap - INT TERM
  for pid in ${pids[@]+"${pids[@]}"}; do kill -TERM -- "-$pid" 2>/dev/null || true; done
  exit 130
}
trap stop INT TERM

# start NAME: runs that make target in the background, and says how it went.
start() {
  names+=("$1")
  (
    SECONDS=0
    if make --no-print-directory "$1" >".check/$1.log" 2>&1; then
      echo "  ✓ $1 (${SECONDS}s)"
    else
      echo "  ✗ $1 (${SECONDS}s)"
      exit 1
    fi
  ) </dev/null &
  pids+=("$!")
}

# Waits for all that started. If any failed, shows what each printed, and stops.
finish() {
  local failed=() i
  for i in ${pids[@]+"${!pids[@]}"}; do
    wait "${pids[$i]}" || failed+=("${names[$i]}")
  done
  pids=()
  names=()
  if [[ ${#failed[@]} -eq 0 ]]; then return; fi
  for name in "${failed[@]}"; do
    printf '\n── %s ──\n' "$name"
    cat ".check/$name.log"
  done
  printf '\nFailed: %s\n' "${failed[*]}" >&2
  exit 1
}

# The website's tests have time limits, and fail on a busy computer, so only
# what's light runs beside them. The databases are for the Go and browser tests.
if needs website; then start test-website; fi
if needs backend || needs browser; then start test-databases; fi
if needs browser || needs screenshots; then start lint-e2e; fi
finish

if needs backend; then
  start lint-backend
  start test-backend
fi
if needs website; then start lint-website; fi
if needs browser; then start e2e-server; fi
# This builds the website, which the browser tests then use.
if needs screenshots; then start screenshots; elif needs browser; then start e2e-website; fi
finish

# By itself, since it ends by timing how fast dashboards answer.
if needs browser; then
  start e2e-run
  finish
fi

echo "Every check this branch needs passed."
