#!/bin/sh
# Registers Glint's MCP server as an API in PocketID, so that PocketID can give
# AI apps access to it. Safe to run again: what exists is left alone.
#
#   POCKETID_API_KEY=… scripts/register-mcp.sh <PocketID's address> <GLINT_MCP_URL>
#
# Two kinds of AI apps can then ask for access, and the user has to agree:
#   - Those that identify themselves, if their address is on PocketID's list of
#     allowed metadata documents.
#   - Those set up by hand on the user's computer, with the client ID glint-mcp.
set -eu

pocketid_url=${1%/}
apis_url=$pocketid_url/api/admin/apis
clients_url=$pocketid_url/api/admin/clients
resource=${2%/}/mcp
client_id=glint-mcp

# The key goes through stdin to keep it out of process lists.
pocketid() {
  printf 'header = "X-API-Key: %s"\n' "$POCKETID_API_KEY" |
    curl --silent --show-error --fail-with-body --config - --header 'Content-Type: application/json' "$@"
}

api=$(pocketid --get --data-urlencode "search=$resource" "$apis_url" |
  jq --arg resource "$resource" '[.data[] | select(.resource == $resource)][0]')
if [ "$api" = null ]; then
  api=$(pocketid --data "$(jq --null-input --arg resource "$resource" '{name: "Glint", resource: $resource}')" "$apis_url")
fi
id=$(echo "$api" | jq --raw-output .id)

if ! echo "$api" | jq --exit-status '[.permissions[]?.key] | contains(["read", "change"])' >/dev/null; then
  api=$(pocketid --request PUT --data '{"permissions": [
    {"key": "read", "name": "Read", "description": "See connections, charts, and dashboards, and run read-only queries on your databases"},
    {"key": "change", "name": "Make changes", "description": "Create, edit, and delete charts, dashboards, and folders, and add connections"}
  ]}' "$apis_url/$id/permissions")
  pocketid --request PUT --data "$(echo "$api" | jq '{enabled: true, permissionIds: [.permissions[].id]}')" \
    "$apis_url/$id/cimd-access" >/dev/null
  echo "Registered Glint's MCP server with PocketID."
fi

status=$(pocketid --output /dev/null --write-out '%{http_code}' "$clients_url/$client_id" 2>/dev/null || true)
case $status in
  200) ;;
  404)
    pocketid --data '{
      "id": "'"$client_id"'",
      "name": "AI app on your computer",
      "callbackURLs": ["http://localhost/callback", "http://127.0.0.1/callback", "cursor://anysphere.cursor-mcp/oauth/callback"],
      "isPublic": true,
      "pkceEnabled": true
    }' "$clients_url" >/dev/null
    pocketid --request PUT --data "$(echo "$api" | jq '{userDelegatedAccess: true, userDelegatedPermissionIds: [.permissions[].id]}')" \
      "$apis_url/$id/clients/$client_id" >/dev/null
    echo "Registered the client ID $client_id for AI apps that are set up by hand."
    ;;
  *)
    echo "PocketID answered with status $status." >&2
    exit 1
    ;;
esac
