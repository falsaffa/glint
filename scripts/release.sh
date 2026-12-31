#!/usr/bin/env bash
# Combines the pending release notes into one file for a version, such as
# docs/releases/0.1.0.md, and removes them. It commits nothing, so the file can
# be read and edited first. See docs/releases/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."

releases=docs/releases
version="${1:-}"
if [[ ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "Give it a version of three numbers: make release version=0.1.0" >&2
  exit 1
fi
last="$(ls "$releases" | sed -nE 's/^([0-9]+\.[0-9]+\.[0-9]+)\.md$/\1/p' | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)"
if [[ -n "$last" && "$(printf '%s\n' "$last" "$version" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)" == "$last" ]]; then
  echo "The last release is $last, so the next has to be higher than that." >&2
  exit 1
fi
if [[ -n "$(git status --porcelain)" ]]; then
  echo "Commit or put away your changes first, so that the release holds nothing else." >&2
  exit 1
fi
./scripts/check-release-notes.sh

shopt -s nullglob
notes=("$releases"/pending/*.md)
kind_of() { sed -nE '2s/^kind: ([a-z]+).*/\1/p' "$1"; }
public=0
internal=()
for note in ${notes[@]+"${notes[@]}"}; do
  if [[ "$(kind_of "$note")" == internal ]]; then internal+=("$note"); else public=$((public + 1)); fi
done
if [[ "$public" == 0 ]]; then
  echo "No pending release note has anything to tell people, so there's nothing to release." >&2
  exit 1
fi

# Prints a note as a list item: what changed, or with "upgrade", what to do first.
item() {
  awk -v want="${2:-text}" '
    { sub(/\r$/, "") }
    NR <= 3 { next }
    /^ *```/ { code = !code }
    !code && $0 == "## Before you upgrade" { part = "upgrade"; next }
    (part == "" ? "text" : part) != want { next }
    /^[ \t]*$/ { if (started) blank = blank "\n"; next }
    { printf "%s%s%s\n", blank, started ? "  " : "- ", $0; started = 1; blank = "" }' "$1"
}

# Prints a heading and its items, or nothing if there are none.
section() {
  [[ -z "$2" ]] || printf '\n## %s\n\n%s\n' "$1" "$2"
}

items_of() {
  local note
  for note in "${notes[@]}"; do
    if [[ "$(kind_of "$note")" == "$1" ]]; then item "$note"; fi
  done
}

upgrade="$(for note in "${notes[@]}"; do
  if [[ "$(kind_of "$note")" != internal ]]; then item "$note" upgrade; fi
done)"

file="$releases/$version.md"
{
  printf '# Glint %s\n\nReleased %s\n' "$version" "$(date '+%B %-d, %Y')"
  section 'Before you upgrade' "$upgrade"
  section Security "$(items_of security)"
  section Added "$(items_of added)"
  section Changed "$(items_of changed)"
  section Fixed "$(items_of fixed)"
  section Removed "$(items_of removed)"
} > "$file"

# What reached this branch since the last release, or since notes began, without
# touching any note. `make check` normally stops these.
since="$(git log -1 --diff-filter=A --format=%H -- "$releases/[0-9]*.md")"
[[ -n "$since" ]] || since="$(git log --diff-filter=A --format=%H -- "$releases/README.md" | tail -1)"
missing="$(git log --first-parent --format=%H "$since..HEAD" | while read -r commit; do
  if git diff --quiet "$commit^1" "$commit" -- "$releases"; then git log -1 --format='  %h %s' "$commit"; fi
done)"

rm "${notes[@]}"

echo "Wrote $file from $public pending release $([[ "$public" == 1 ]] && echo note || echo notes)."
if [[ ${#internal[@]} -gt 0 ]]; then
  echo
  echo "Left out, as internal:"
  printf '  %s\n' "${internal[@]##*/}"
fi
if [[ -n "$missing" ]]; then
  echo
  echo "These had no release note. Add any that people should know about to $file:"
  echo "$missing"
fi
echo
echo "Read and edit it, then commit it together with the removed notes. To undo it all instead:"
echo "  rm $file && git restore $releases"
echo
echo "Then, as docs/release-process.md says: run make check and make scan, and open a pull"
echo "request. Once it's merged, tag its merge commit v$version and push the tag, which"
echo "publishes the image and the GitHub release."
