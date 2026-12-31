#!/usr/bin/env bash
# Checks that every pending release note can go in a release. With "branch",
# also checks that this branch has one. See docs/releases/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."

pending=docs/releases/pending
failed=0
fail() {
  echo "$1" >&2
  failed=1
}

shopt -s nullglob dotglob
for file in "$pending"/*; do
  name="$(basename "$file")"
  [[ "$name" == .DS_Store ]] && continue
  if [[ ! "$name" =~ ^20[0-9]{12}-[a-z0-9]+(-[a-z0-9]+)*\.md$ ]]; then
    fail "$file: name it by the time it was made, with make release-note name=saved-views."
    continue
  fi
  problem="$(awk '
    { sub(/\r$/, "") }
    NR == 1 && $0 != "---" { print "start it with ---, a line with its kind, and ---."; exit }
    NR == 2 && $0 !~ /^kind: (added|changed|fixed|removed|security|internal) *$/ {
      print "its second line must be kind: added, changed, fixed, removed, security, or internal."; exit
    }
    NR == 3 && $0 != "---" { print "its third line must be ---."; exit }
    NR == 2 { internal = /internal/ }
    NR <= 3 { next }
    /^ *```/ { code = !code }
    !code && $0 == "## Before you upgrade" {
      if (!text) { print "say what changed above \"## Before you upgrade\"."; exit }
      if (upgrade) { print "it has \"## Before you upgrade\" twice."; exit }
      if (internal) { print "a change with something to do before upgrading isn\047t internal."; exit }
      upgrade = 1; next
    }
    !code && /^#+ / { print "its only heading can be \"## Before you upgrade\", not \"" $0 "\"."; exit }
    /[^ \t]/ { if (upgrade) steps = 1; else text = 1 }
    END {
      if (NR < 3) print "it has no kind."
      else if (!text) print "say what changed, below its kind."
      else if (upgrade && !steps) print "say what to do under \"## Before you upgrade\"."
      else if (code) print "a block of code has no end."
    }' "$file" | head -1)"
  [[ -z "$problem" ]] || fail "$file: $problem"
done

if [[ "${1:-}" == branch ]]; then
  # It exits with 3 where there's no main to compare with.
  changed="$(./scripts/changed-files.sh)" || { code=$?; [[ $code == 3 ]] || exit "$code"; }
  if [[ -n "$changed" ]] && ! grep -qE '^docs/releases/(pending/20[^/]*|[0-9]+\.[0-9]+\.[0-9]+)\.md$' <<<"$changed"; then
    fail "This branch has no release note. Add one with make release-note name=saved-views, or update the pending one it continues. If nobody would notice the change, its kind is internal."
  fi
fi

exit "$failed"
