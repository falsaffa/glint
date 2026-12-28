#!/bin/sh
# Runs a command with the settings for local development: those in dev.env, and
# this computer's own encryption key, which is made the first time. As in
# `scripts/with-dev-env.sh backend/bin/glint setup-link`.
set -eu

if [ -z "${GLINT_ENCRYPTION_KEY:-}" ]; then
  # Outside the repo, since every clone of Glint on a computer shares one
  # database, whose saved passwords only this key can read.
  key="${XDG_CONFIG_HOME:-$HOME/.config}/glint/dev-encryption-key"
  if [ ! -s "$key" ]; then
    mkdir -p "$(dirname "$key")"
    new="$(mktemp "$key.XXXXXX")" # Only its owner can read it.
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n' >"$new"
    # Never replaces a key, such as one that another clone has just made.
    ln "$new" "$key" 2>/dev/null || true
    rm -f "$new"
    echo "Made an encryption key for local development, in $key" >&2
  fi
  GLINT_ENCRYPTION_KEY="$(cat "$key")"
fi
export GLINT_ENCRYPTION_KEY

set -a
. "$(dirname "$0")/../dev.env"
set +a
exec "$@"
