#!/bin/sh
# Creates the 1Password items that dev.env refers to, and registers Glint with
# the local PocketID. Whatever already exists is left alone, so this is safe to
# run again.
set -eu
cd "$(dirname "$0")/.."

vault=Glint
client_id=glint-local
client_item=local-pocketid-client
clients_url=http://localhost:1411/api/admin/clients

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

# Calls PocketID. The key goes through stdin to keep it out of process lists.
pocketid() {
  printf 'header = "X-API-Key: %s"\n' "$DEV_POCKETID_API_KEY" |
    curl --silent --show-error --config - --header 'Content-Type: application/json' "$@"
}

# Reads PocketID's reply from stdin and saves the secret at the given jq path.
save_client_secret() {
  if has_item "$client_item"; then
    op item delete "$client_item" --vault "$vault" --archive
  fi
  jq --exit-status --arg title "$client_item" "$1 | strings | {
    title: \$title, category: \"PASSWORD\",
    fields: [{id: \"password\", type: \"CONCEALED\", purpose: \"PASSWORD\", label: \"password\", value: .}]
  }" | op item create --vault "$vault" - >/dev/null
  has_item "$client_item" || { echo "Couldn't save the $client_item item." >&2; exit 1; }
  echo "Saved the $client_item item."
}

# Fails here, with 1Password's own message, if the CLI isn't signed in.
op vault list >/dev/null
if ! op vault get "$vault" >/dev/null 2>&1; then
  op vault create "$vault" >/dev/null
  echo "Created the $vault vault."
fi

generate_item local-postgres
generate_item local-encryption-key
generate_item local-pocketid-encryption-key
generate_item local-pocketid-api-key

DEV_POCKETID_ENCRYPTION_KEY=$(op read "op://$vault/local-pocketid-encryption-key/password")
DEV_POCKETID_API_KEY=$(op read "op://$vault/local-pocketid-api-key/password")
export DEV_POCKETID_ENCRYPTION_KEY DEV_POCKETID_API_KEY
docker compose --profile dev up --detach --wait pocketid

status=$(pocketid --output /dev/null --write-out '%{http_code}' "$clients_url/$client_id")
case $status in
  404)
    pocketid --fail --data '{
      "id": "'"$client_id"'",
      "name": "Glint (local)",
      "callbackURLs": ["http://localhost:1228/auth/pocketid/callback"],
      "pkceEnabled": true,
      "skipConsent": true
    }' "$clients_url" | save_client_secret .createdSecret.secret
    echo "Registered Glint with PocketID."
    ;;
  200)
    if ! has_item "$client_item"; then
      pocketid --fail --data '{}' "$clients_url/$client_id/secrets" | save_client_secret .secret
    fi
    ;;
  *)
    echo "PocketID answered with status $status. Check: docker compose logs pocketid" >&2
    exit 1
    ;;
esac

POCKETID_API_KEY=$DEV_POCKETID_API_KEY ./scripts/register-mcp.sh http://localhost:1411 http://localhost:1230

echo "Secrets are ready."
