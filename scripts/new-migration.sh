#!/usr/bin/env bash
# Adds an empty goose migration named by the current time in UTC, such as
# backend/migrations/20261222153000_add_widgets.sql. Times rather than serial
# numbers let several branches add migrations at once without clashing.
set -euo pipefail

name="${1:-}"
if [[ ! "$name" =~ ^[a-z0-9_]+$ ]]; then
  echo "Give it a name of lowercase letters, digits, and underscores: make migration name=add_widgets" >&2
  exit 1
fi

file="backend/migrations/$(date -u +%Y%m%d%H%M%S)_${name}.sql"
if [[ -e "$file" ]]; then
  echo "$file already exists. Wait a second and try again." >&2
  exit 1
fi
printf -- '-- +goose Up\n\n-- +goose Down\n' > "$file"
echo "Created $file"
