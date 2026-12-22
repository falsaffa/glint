# Glint

AI-first analytics for small and medium businesses.

## Run it locally

You need Go, Node, Docker, and the [1Password CLI](https://developer.1password.com/docs/cli/get-started/) with desktop app integration turned on.

```sh
make install
make secrets   # creates a "Glint" vault in 1Password and registers Glint with PocketID
make dev
```

The first time:

1. Open http://localhost:1411/setup and create your local PocketID account with a passkey.
2. Open http://localhost:1228 and sign in with PocketID.

Run `make secrets` again whenever `dev.env` gains a secret, or if you delete PocketID's Docker volume.

## Connect an AI app

`make secrets` registers Glint's MCP server with your local PocketID, so run it once more if you set up Glint before it had one. Sign in to Glint on the website first, since AI apps can only act for people who have, and turn on AI apps in **Settings › AI**. Then, in Claude Code:

```sh
claude mcp add --transport http --client-id glint-mcp glint http://localhost:1230/mcp
```

Or open **Connect AI apps (MCP)** in Glint's account menu, which has the steps for each app and lets you choose what it may do.

Run `/mcp` in Claude Code to sign in with PocketID, which asks what to allow. Other apps on your computer need the same address and client ID.

For a Glint that is deployed:

1. Set `GLINT_MCP_URL` to the address AI apps reach port 1230 at. Apps in the cloud, such as claude.ai and ChatGPT, need HTTPS, and must be able to reach PocketID too.
2. Set PocketID's `CIMD_URL_ALLOWLIST` as in [compose.yaml](compose.yaml). Claude, ChatGPT, and VS Code then need only the address, without a client ID.
3. Run `POCKETID_API_KEY=… scripts/register-mcp.sh <PocketID's address> <GLINT_MCP_URL>`.

See [CLAUDE.md](CLAUDE.md) for the other commands and [docs/](docs/) for what we're building.
