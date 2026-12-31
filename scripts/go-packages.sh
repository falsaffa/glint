#!/usr/bin/env bash
# Lists the Go packages to test: all of them, or one share, such as 1/2 for the
# first of two. Every package is in exactly one share.
set -euo pipefail
cd "$(dirname "$0")/../backend"

shard="${1:-1/1}"
if [[ ! "$shard" =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] || ((BASH_REMATCH[1] > BASH_REMATCH[2])); then
  echo "$shard isn't a share of the packages. Write it as 1/2." >&2
  exit 1
fi
go list ./... | awk -v share="${BASH_REMATCH[1]}" -v shares="${BASH_REMATCH[2]}" 'NR % shares == share % shares'
