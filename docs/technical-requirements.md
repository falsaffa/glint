# Technical Requirements

## Complete Stack

- Single-tenant: each customer runs their own Glint instance with its own Glint database.
- Should be able to merge into a single container via Docker. With ports for (1) client: 1228, (2) ConnectRPC: 1229, (3) MCP: 1230. The client port also serves the other two, so it's the only one the image exposes, and the only one a deployed Glint needs. People host it with only Docker, with a Postgres and image bucket that come with it or their own. See [self-host](../self-host/README.md).
- API definitions live in `proto/`, and generate both the Go and TypeScript code.
- Local development needs Go, Node, and Docker, and no secrets from anyone. The local encryption key is made on the first run and kept on the computer, outside the repo. Secrets are never committed. See [Run without 1Password](specs/20261228080621-run-without-1password.md).
- Auth:
  - Passkeys built in, and never passwords. Any OpenID Connect provider, such as PocketID, as an option. See [Sign in without PocketID](specs/20261223144432-sign-in-without-pocketid.md).
  - Should support Google auth (postponed; a custom OpenID Connect provider comes first)
  - Session token for client authentication, not JWT. AI apps get opaque OAuth tokens from Glint itself, which stores only their hashes.

## Backend

- Golang
- Uses ConnectRPC to interface with frontend clients. Browsers can't call native gRPC, and ConnectRPC still serves standard gRPC clients.
- Uses Postgres as a backing service. It runs outside the Glint container.
- Uses [goose](https://github.com/pressly/goose) for Postgres migrations. New migrations are named by the time they were made (`YYYYMMDDHHMMSS_name.sql`, UTC), not by serial number, so branches can add them at once.
- Uses NATS Jetstream for anything that requires pubsub or queues. NATS is embedded in the Go binary.
- Models should be hand written, I don't want a DB dependency like sqlboiler.
- Everything people can make and open is searchable, including every new kind of thing added later. See `docs/specs/013-search.md`.
- All queries to a customer's database go through the Glint server, read-only. The browser never connects to it directly or receives its credentials.
- Customers' databases can be PostgreSQL, BigQuery, ClickHouse 24.8 and later, or MongoDB 5.0 and later. MongoDB is queried with aggregation pipelines written as JSON, through the official Go driver. See [the spec](specs/20261227091211-mongodb-connections.md).

## Website

- React typescript with Vite
- Mantine 9.9.x for UI components. It provides all the core ones, and as much of the rest as possible.
- Something niche that Mantine doesn't have comes from the library that's best at that one thing, used for nothing else. Its spec says why it was chosen. So far:
  - CodeMirror for code editors (SQL and JSON)
  - Tiptap, through Mantine's own editor, for documents
  - Apache ECharts for charts
  - React Flow for the diagram of a database's schema, with dagre to work out where tables go. See [the spec](specs/20261228080159-schema-viewer.md).
- React redux for state management.

## Chart analysis

- The math is in Rust, compiled to one WebAssembly file that the website and the server both run, so their answers are the same. It's built in Docker, so nobody needs to install Rust. See [the spec](specs/20261225115311-simpler-analyze.md).
- It gives numbers, not conclusions: least squares, percentiles, and an ordinary prediction interval, which people can check in a textbook or with their own SQL. A test compares it with Postgres.

## Testing

- Go tests run against real Postgres, ClickHouse, and MongoDB, on the oldest version Glint supports and a new one. Website tests use Vitest.
- End-to-end tests use Playwright, against the built website and the real server. See [the spec](specs/20261223075200-end-to-end-tests.md).
- Every check runs locally with `make check`. There's no CI yet.
