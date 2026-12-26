#!/bin/sh
# Starts Postgres, the image bucket, the backend, and the website. Run it
# through `make dev`, which supplies the secrets.
set -eu
cd "$(dirname "$0")/.."

docker compose --profile dev up --detach --wait postgres images
(cd backend && go build -o bin/glint ./cmd/glint)
# A new Glint prints the link that sets it up. One that's set up says nothing.
backend/bin/glint setup-link 2>/dev/null || true

exec website/node_modules/.bin/concurrently --kill-others --names backend,website \
  "backend/bin/glint" \
  "npm --prefix website run dev"
