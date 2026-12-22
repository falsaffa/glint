# Glint

AI-first analytics for small and medium businesses. Single-tenant: one instance per customer.

Read before starting work:
- `docs/project-overview.md` and `docs/business-case.md`: what we're building and for whom
- `docs/technical-requirements.md`: stack choices, which are firm
- `docs/specs/`: one file per feature, with acceptance criteria and build order

## Commands

| Command | Does |
|---|---|
| `make install` | Install dependencies |
| `make secrets` | Create any missing local secrets in 1Password, and register Glint and its MCP server with the local PocketID. Safe to repeat |
| `make dev` | Run everything at http://localhost:1228 |
| `make test` | Run all tests (starts throwaway Postgres servers on 5433 and 5434) |
| `make lint` | Formatting, types, and static checks |
| `make generate` | Regenerate code and MCP tools after changing `proto/`, or the chart config |
| `make image` | Build the Docker image |

## Layout

- `proto/`: API definitions. Never edit the generated code in `backend/gen` or `website/src/gen`.
- `backend/`: Go server. `cmd/glint` wires it together; packages live in `internal/`.
- `backend/migrations/`: goose SQL files, run on startup. Never edit one that has been merged; add a new one.
- `website/`: React app, organized by feature in `src/features/`. The chart engine is in `src/charts/`.
- `schemas/`: the published JSON Schema for chart configs. Generated; don't edit.

## Ports

1228 website (and API on the same origin), 1229 API only, 1230 MCP. Local development also uses 5432 (Postgres) and 1411 (PocketID).

## Rules

- Database models and queries are hand-written with pgx. No ORM or model generator.
- UI uses Mantine components only, except CodeMirror for code editors and ECharts for charts.
- Charts are described by the config in `website/src/charts/config.ts`. Only `compile.ts` and `EChart.tsx` may know about ECharts, and raw ECharts options are never accepted. After changing the config, run `make generate` and add the setting to the form in `website/src/charts/form/`; a test fails if a setting has no field.
- Charts never sum, drop, or fill in data silently. Text from data or configs goes into text nodes or the canvas, never HTML.
- `/playground/charts` is public, so it must never call the API.
- The Glint database is the source of truth for background jobs. The embedded NATS keeps nothing across restarts.
- Every API method needs a session: register new services on the `rpc` mux in `backend/internal/server/server.go`. Never log session tokens.
- MCP tools are made from `proto/`: every method needs a comment, which AI apps read, and an `mcp` option with its effect or why it's hidden. If AI apps need something more, add it to the API, not to `backend/internal/mcpserver`. See `docs/specs/009-mcp.md`.
- AI apps can read and add connections, but never change or delete them. No other method that takes or returns a password or token may be exposed over MCP.
- AI apps get their access tokens, which are JWTs, from PocketID. Glint only checks them (`backend/internal/auth/apps.go`). The website still uses session tokens.
- All access to a customer's database goes through the Glint server, and only `backend/internal/source` connects to it. Nothing else may, least of all the browser, and no API may return a stored password.
- Run users' SQL only with `source.Query`, which keeps it read-only. Never use pgx's simple protocol (`PgConn.Exec`) for it.
- Never store or log rows from a customer's database.
- Secrets come from 1Password. `dev.env` holds only `op://` references.
- Each build step gets its own branch. `make lint` and `make test` must pass before it's done.
