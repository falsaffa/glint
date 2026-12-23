#!/usr/bin/env bash
# Looks for dependencies with known vulnerabilities, and for committed secrets.
# Needs the internet: the lists of vulnerabilities change daily.
set -uo pipefail
cd "$(dirname "$0")/.."

out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

names=() pids=()
scan() { # name, command...
  local name="$1"
  shift
  "$@" >"$out/${#names[@]}" 2>&1 &
  names+=("$name")
  pids+=("$!")
}

scan "Go dependencies" go -C backend run golang.org/x/vuln/cmd/govulncheck@v1.11.0 ./...
scan "Website dependencies" npm --prefix website audit
scan "End-to-end test dependencies" npm --prefix e2e audit
scan "Chart analysis dependencies" docker run --rm --volume "$PWD/analysis:/analysis:ro" \
  ghcr.io/google/osv-scanner:v2.8.1 scan source --lockfile /analysis/Cargo.lock
# Reads every commit on every branch. It never prints a secret it finds.
scan "Committed secrets" docker run --rm --network none --volume "$PWD:/repo:ro" \
  ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --config /repo/.gitleaks.toml --redact=100 --no-banner --no-color --verbose

failed=0
for i in "${!names[@]}"; do
  if wait "${pids[$i]}"; then
    echo "ok      ${names[$i]}"
  else
    failed=1
    echo "FAILED  ${names[$i]}"
    sed 's/^/        /' "$out/$i"
  fi
done
exit "$failed"
