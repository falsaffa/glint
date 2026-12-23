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

Glint is the authorization server for its own MCP server, so nothing needs registering. Turn on AI apps in **Settings › AI**. Then, in Claude Code:

```sh
claude mcp add --transport http --client-id glint-mcp glint http://localhost:1230/mcp
```

Or open **Connect AI apps (MCP)** in Glint's account menu, which has the steps for each app and lets you choose what it may do.

Run `/mcp` in Claude Code to connect. Glint opens and asks what to allow, and **Connected apps** on your Account page disconnects it. Other apps on your computer need the same address and client ID.

For a Glint that is deployed:

1. Set `GLINT_MCP_URL` to the address AI apps reach port 1230 at. Apps in the cloud, such as claude.ai and ChatGPT, need HTTPS.
2. Claude, ChatGPT, and VS Code then need only the address, without a client ID, since they identify themselves with a metadata document. To let other such apps ask for access, set `GLINT_MCP_APPS` to the addresses of their documents, separated by commas. It starts as `https://claude.ai/oauth/*, https://chatgpt.com/oauth/*, https://vscode.dev/oauth/*`.

See [CLAUDE.md](CLAUDE.md) for the other commands and [docs/](docs/) for what we're building.
