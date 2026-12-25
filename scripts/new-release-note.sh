#!/usr/bin/env bash
# Adds an empty release note named by the current time in UTC, such as
# docs/releases/pending/20261223153000-saved-views.md. A file for each change
# lets several branches add notes at once without clashing.
set -euo pipefail
cd "$(dirname "$0")/.."

name="${1:-}"
if [[ ! "$name" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]]; then
  echo "Give it a name of lowercase letters, digits, and hyphens: make release-note name=saved-views" >&2
  exit 1
fi

file="docs/releases/pending/$(date -u +%Y%m%d%H%M%S)-${name}.md"
if [[ -e "$file" ]]; then
  echo "$file already exists. Wait a second and try again." >&2
  exit 1
fi
mkdir -p docs/releases/pending
printf -- '---\nkind: \n---\n\n' > "$file"
echo "Created $file"
echo "Set its kind to added, changed, fixed, removed, security, or internal, and say below what's different for people who use or run Glint. See docs/releases/README.md."
