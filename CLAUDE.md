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
| `make secrets` | Create any missing local secrets in 1Password, and register Glint with the local PocketID. Safe to repeat |
| `make dev` | Run everything at http://localhost:1228 |
| `make test` | Run all tests (starts throwaway Postgres servers on 5433 and 5434) |
| `make lint` | Formatting, types, and static checks |
| `make generate` | Regenerate code after changing `proto/` |
| `make image` | Build the Docker image |

## Layout

- `proto/`: API definitions. Never edit the generated code in `backend/gen` or `website/src/gen`.
- `backend/`: Go server. `cmd/glint` wires it together; packages live in `internal/`.
- `backend/migrations/`: goose SQL files, run on startup. Never edit one that has been merged; add a new one.
- `website/`: React app, organized by feature in `src/features/`.

## Ports

1228 website (and API on the same origin), 1229 API only, 1230 reserved for MCP. Local development also uses 5432 (Postgres) and 1411 (PocketID).

## Rules

- Database models and queries are hand-written with pgx. No ORM or model generator.
- UI uses Mantine components only. CodeMirror, for the SQL editor, is the one exception.
- The Glint database is the source of truth for background jobs. The embedded NATS keeps nothing across restarts.
- Every API method needs a session: register new services on the `rpc` mux in `backend/internal/server/server.go`. Never log session tokens.
- All access to a customer's database goes through the Glint server, and only `backend/internal/source` connects to it. Nothing else may, least of all the browser, and no API may return a stored password.
- Run users' SQL only with `source.Query`, which keeps it read-only. Never use pgx's simple protocol (`PgConn.Exec`) for it.
- Never store or log rows from a customer's database.
- Secrets come from 1Password. `dev.env` holds only `op://` references.
- Each build step gets its own branch. `make lint` and `make test` must pass before it's done.
