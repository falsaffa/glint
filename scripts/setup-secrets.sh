#!/bin/sh
# Creates the 1Password vault and items that dev.env refers to. Existing ones
# are left alone, so this is safe to run again.
set -eu

op whoami >/dev/null 2>&1 || op vault list >/dev/null

if ! op vault get Glint >/dev/null 2>&1; then
  op vault create Glint >/dev/null
  echo "Created the Glint vault."
fi

if ! op item get local-postgres --vault Glint >/dev/null 2>&1; then
  op item create --vault Glint --category password --title local-postgres \
    --generate-password=32,letters,digits >/dev/null
  echo "Created the local-postgres item."
fi

echo "Secrets are ready."
