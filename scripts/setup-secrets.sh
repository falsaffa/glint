#!/bin/sh
# Creates the 1Password items that dev.env refers to. Whatever already exists
# is left alone, so this is safe to run again.
set -eu
cd "$(dirname "$0")/.."

vault=Glint

has_item() {
  op item get "$1" --vault "$vault" >/dev/null 2>&1
}

generate_item() {
  if ! has_item "$1"; then
    op item create --vault "$vault" --category password --title "$1" \
      --generate-password=32,letters,digits >/dev/null
    echo "Created the $1 item."
  fi
}

# Fails here, with 1Password's own message, if the CLI isn't signed in.
op vault list >/dev/null
if ! op vault get "$vault" >/dev/null 2>&1; then
  op vault create "$vault" >/dev/null
  echo "Created the $vault vault."
fi

generate_item local-postgres
generate_item local-encryption-key
# The key and secret of the image bucket that `make dev` runs.
generate_item local-image-bucket-key
generate_item local-image-bucket-secret

echo "Secrets are ready."
