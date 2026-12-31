# Connect an AI app

Glint is the authorization server for its own MCP server, so nothing needs registering. Turn on AI apps in **Settings › AI**. Then, in Claude Code, with your Glint's address:

```sh
claude mcp add --transport http --client-id glint-mcp glint https://glint.example.com/mcp
```

A Glint run with `make dev` serves AI apps at `http://localhost:1230/mcp` instead.

Or open **Connect AI apps (MCP)** in Glint's account menu, which has the steps for each app and lets you choose what it may do.

Run `/mcp` in Claude Code to connect. Glint opens and asks what to allow, and **Connected apps** on your Account page disconnects it. Other apps on your computer need the same address and client ID.

Ask for a chart, and apps that can show one, such as Claude, ChatGPT, and Cursor, show Glint's own in the conversation. Claude Code can't yet, so it gives a link that opens the chart in Glint. `make dev` gives only links too.

## For a Glint that is deployed

1. Apps connect to `/mcp` at Glint's own address, such as `https://glint.example.com/mcp`, so there's nothing to set. To keep them on an address of their own instead, send it to port 1230 and set `GLINT_MCP_URL` to it, without a path. Apps in the cloud, such as claude.ai and ChatGPT, need HTTPS.
2. Claude, ChatGPT, and VS Code then need only the address, without a client ID, since they identify themselves with a metadata document. To let other such apps ask for access, set `GLINT_MCP_APPS` to the addresses of their documents, separated by commas. It starts as `https://claude.ai/oauth/*, https://chatgpt.com/oauth/*, https://vscode.dev/oauth/*`.
