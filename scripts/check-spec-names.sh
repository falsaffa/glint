#!/usr/bin/env bash
# Refuses specs with a new serial number. 001 to 013 came before specs were
# named by time, and keep their names.
set -euo pipefail

bad="$(ls docs/specs | grep -vE '^(00[1-9]|01[0-3]|20[0-9]{12})-[a-z0-9]+(-[a-z0-9]+)*\.md$' || true)"
if [[ -n "$bad" ]]; then
  echo "Name specs by the time they were made, with make spec name=saved-views. These aren't:" >&2
  echo "$bad" >&2
  exit 1
fi
