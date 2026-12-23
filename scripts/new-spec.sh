#!/usr/bin/env bash
# Adds an empty spec named by the current time in UTC, such as
# docs/specs/20261223153000-saved-views.md. Times rather than serial numbers
# let several branches add specs at once without clashing.
set -euo pipefail

name="${1:-}"
if [[ ! "$name" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]]; then
  echo "Give it a name of lowercase letters, digits, and hyphens: make spec name=saved-views" >&2
  exit 1
fi

file="docs/specs/$(date -u +%Y%m%d%H%M%S)-${name}.md"
if [[ -e "$file" ]]; then
  echo "$file already exists. Wait a second and try again." >&2
  exit 1
fi
words="${name//-/ }"
title="$(printf '%s' "${words:0:1}" | tr '[:lower:]' '[:upper:]')${words:1}"
cat > "$file" <<SPEC
# $title

Status: Draft

## Goal

## Requirements

## Design

## Acceptance Criteria

- [ ] 
- [ ] Its main journey has an end-to-end test.

## Build Order

## Decisions to Confirm
SPEC
echo "Created $file"
