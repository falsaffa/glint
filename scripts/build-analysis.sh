#!/usr/bin/env bash
# Compiles the chart analysis in analysis/ for the server and the website, which
# run the very same file. Does nothing if it's already up to date.
#
#   build-analysis.sh          compile it if its source changed
#   build-analysis.sh check    only say whether it's up to date
#   build-analysis.sh measure  measure how often its range holds the next value
set -euo pipefail
cd "$(dirname "$0")/.."

server=backend/internal/analysis/analysis.wasm
website=website/src/charts/analyze/analysis.wasm
stamp=backend/internal/analysis/analysis.source

if [[ "${1:-}" == measure ]]; then
  image="$(docker build --quiet --target test analysis)"
  exec docker run --rm "$image" cargo run --quiet --release --locked --example accuracy "${2:-400}"
fi

# Which source the file was made from, and what the file itself is.
source="$(cd analysis && find Cargo.toml Cargo.lock Dockerfile src -type f | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256 | cut -d' ' -f1)"
made() { shasum -a 256 "$1" 2>/dev/null | cut -d' ' -f1; }
up_to_date() { [[ "$(cat "$stamp" 2>/dev/null)" == "$source $(made "$server")" && "$(made "$server")" == "$(made "$website")" ]]; }

if up_to_date; then
  exit 0
fi
if [[ "${1:-}" == check ]]; then
  echo "The compiled chart analysis doesn't match analysis/. Run make generate." >&2
  exit 1
fi
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
docker build --output "type=local,dest=$out" analysis
mkdir -p "$(dirname "$server")" "$(dirname "$website")"
install -m 644 "$out/analysis.wasm" "$server"
install -m 644 "$out/analysis.wasm" "$website"
echo "$source $(made "$server")" >"$stamp"
