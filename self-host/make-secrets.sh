#!/bin/sh
# Makes .env, with the secrets that compose.yaml needs. It never replaces one,
# since the passwords saved in Glint can be read only with its encryption key.
set -eu
cd "$(dirname "$0")"

if [ -e .env ]; then
  echo "There's a .env already, so nothing was changed." >&2
  exit 1
fi
umask 077 # Only you can read it.
for name in GLINT_ENCRYPTION_KEY GLINT_DATABASE_PASSWORD GLINT_IMAGE_BUCKET_SECRET; do
  echo "$name=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
done >.env
echo "Made .env. Keep a copy somewhere safe: without it, the passwords saved in Glint are lost."
