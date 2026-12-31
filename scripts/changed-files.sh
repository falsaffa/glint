#!/usr/bin/env bash
# Lists every file that differs from where this branch left main, committed or
# not, with both names of a renamed one. Exits with 3 if there's no
# main to compare with.
set -euo pipefail
cd "$(dirname "$0")/.."

# The last commit shared with main, here or on GitHub, whichever is newer.
mains=()
for ref in main origin/main; do
  if git rev-parse --verify --quiet "$ref^{commit}" >/dev/null; then mains+=("$ref"); fi
done
if [[ ${#mains[@]} -eq 0 ]]; then
  echo "There's no main branch here to compare with." >&2
  exit 3
fi
base="$(git merge-base HEAD "${mains[@]}")"
git diff --no-renames --name-only "$base"
git ls-files --others --exclude-standard
