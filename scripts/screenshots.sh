#!/usr/bin/env bash
# Compares how charts look with the screenshots in e2e/visual/screenshots, in
# Playwright's Docker image. With "update", replaces the ones that differ.
set -euo pipefail
cd "$(dirname "$0")/.."

mode=none
case "${1:-}" in
  "") ;;
  update) mode=changed; shift ;;
esac

# The image has to be for the same version as the package.
version="$(sed -n 's/.*"@playwright\/test": "\(.*\)".*/\1/p' e2e/package.json)"
mkdir -p e2e/visual/{screenshots,results,report}
docker run --rm --init --ipc=host --network none \
  --user "$(id -u):$(id -g)" --env HOME=/tmp \
  --volume "$PWD:/glint:ro" --volume "$PWD/e2e/visual:/glint/e2e/visual" \
  --workdir /glint/e2e \
  "mcr.microsoft.com/playwright:v$version-noble" \
  node_modules/.bin/playwright test --config visual --update-snapshots="$mode" "$@"

if [[ "$mode" == changed ]]; then
  git status --short e2e/visual/screenshots
fi
