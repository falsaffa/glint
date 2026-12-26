# 001: Sign-in, Postgres Connection, and Raw SQL

Status: Built, except Google sign-in (postponed)

## Goal

A user can sign in, connect Glint to their Postgres database, browse its schema, and run raw SQL against it. Glint stores the database's schema, never its data.

In this spec, **Glint database** means Glint's own Postgres, and **source database** means the customer's.

## Scope

1. Sign in and out with PocketID.
2. Add, test, edit, and delete a Postgres connection.
3. Sync the source database's schema into the Glint database.
4. Browse the synced schema.
5. Run a raw SQL query and see the results in a table.

### Not in this pass

- Google sign-in and the email allowlist. They're specified below, but postponed.
- Multiple organizations in one instance. Glint is single-tenant, so nothing in the Glint database is keyed by organization.
- AI querying, MCP, and the context layer (glossary, metrics, segments)
- Charts, dashboards, saved questions, and query history
- Source databases other than Postgres. This pass needed version 14 or newer; Glint now supports Postgres 10 and newer
- SSH tunnels and client certificates
- A certificate authority of the organization's own. Verify checks a server's certificate against the authorities that Glint's machine trusts
- Scheduled schema syncs
- Roles and per-connection permissions. Every signed-in user can manage and query every connection.
- Email/password sign-in, and managing users in the UI

## Requirements

### Sign-in

- PocketID and Google both use OpenID Connect: the authorization code flow with PKCE, plus state and nonce checks.
- Providers are configured by environment variable. The sign-in page shows only the configured ones, and Glint refuses to start if there are none.
- Access is limited as follows:
  - **Google:** requires an allowlist of email addresses or domains, because anyone can have a Google account. Glint refuses to start if Google is configured without one.
  - **PocketID:** access is managed in PocketID. The allowlist is optional.
  - Where an allowlist applies, the provider must report the email as verified. The list is checked on every request, so removing someone takes effect once Glint restarts with the new list.
- A user record is created on first sign-in and identified by provider and subject ID, not email. The same person using both providers has two user records.
- Sessions use a random opaque token, not a JWT. The browser holds it in an `HttpOnly`, `SameSite=Lax` cookie, which is also `Secure` when Glint is served over HTTPS. The Glint database stores only a hash of it.
- Sessions expire after 7 days. Signing out ends the session on the server immediately.
- Every API method requires a valid session by default, and requests from other origins are rejected.

### Connections

- Fields: name, host, port, database, username, password, SSL mode.
- The SSL modes are Require, which a new connection starts on, Verify, Prefer, and Disable. Require always uses SSL. Verify also checks the server's certificate, against the authorities that Glint's machine trusts. Prefer goes without SSL when the server doesn't offer it, and Disable never uses it.
- A server chooses how a password is proved. Glint answers with a hash, as MD5 and SCRAM ask for, in every mode. It sends the password itself only in Verify, where it knows who the server is. In the other modes, whoever answers at the address could be someone in between, so Glint hangs up without sending it, and the error says to choose Verify or to have the server use `scram-sha-256`.
- "Test connection" works before saving. Errors distinguish an unreachable host, bad credentials, a missing database, and an SSL failure.
- Saving runs the same test, and a connection that fails it is not saved.
- Passwords are encrypted with AES-256-GCM, using a key derived from the `GLINT_ENCRYPTION_KEY` environment variable. Glint refuses to start unless it has at least 32 characters.
- The API never returns a password, and passwords are never logged. Leaving the password blank when editing keeps the existing one. Changing the host, port, or SSL mode requires entering it again, so nobody can capture a stored password by pointing the connection at their own server.
- Deleting a connection deletes its synced schema and leaves the source database untouched.

### Schema sync

- Syncs schemas, tables, views, materialized views, columns (type, nullability, position), primary keys, foreign keys, and table/column comments.
- Reads only the Postgres system catalogs, never table rows. Excludes system schemas such as `pg_catalog` and `information_schema`, individual partitions (the parent table covers them), and anything the database user can't read.
- Runs after a connection is created, after its connection details change, and when a user clicks "Refresh schema".
- Runs as a background job on NATS JetStream. Only one sync runs per connection at a time.
- The Glint database holds the sync status: pending, running, succeeded, or failed, with the last success time and any error. Syncs left pending or running by a restart are queued again on startup.
- Each sync is applied in one transaction, so a failed sync leaves the previous schema intact.
- Tables and columns that disappear from the source are marked as removed, not deleted, because metrics and segments will later refer to them. Removed items are hidden from the schema browser.

### Running SQL

- Every query goes from the browser to the Glint server, which runs it on the source database. The browser never connects to a source database or receives its credentials.
- One statement per run. Glint sends it to the source database and returns the results without storing or logging them.
- Queries are read-only, with two layers of protection:
  1. Each query runs in a `READ ONLY` transaction, using the extended query protocol so that multiple statements are rejected.
  2. The connection form recommends a read-only database user and shows the SQL to create one. This layer matters because a read-only transaction does not block every side effect, such as functions that terminate other sessions.
- Each query gets its own connection, so one query's settings can't affect the next.
- "Test connection" warns when the database user can change data.
- Default limits, configurable by environment variable:

| Limit | Default | When reached |
|---|---|---|
| Run time (`GLINT_QUERY_TIMEOUT`) | 30 seconds | Query is cancelled with a clear error |
| Rows (`GLINT_QUERY_MAX_ROWS`) | 10,000 | Results are cut off and labelled as truncated |
| Result size (`GLINT_QUERY_MAX_BYTES`) | 10 MB | Results are cut off and labelled as truncated |
| [Dashboards' results](20261225155221-cache-dashboard-results.md) kept in memory, in all (`GLINT_CACHE_MAX_BYTES`) | 256 MB | Those used longest ago are dropped |

- Only so many queries run at once on a database, 8 unless an admin changes it, and the others wait their turn. See [Limit Queries on a Database](20261225143748-limit-database-queries.md).
- Cancelling in the UI also cancels the query in the source database.
- Postgres errors are shown with their message and position, when available.
- `bigint` and `numeric` values are sent as strings so the browser doesn't lose precision. Nulls are visually distinct from empty strings.

## Design

### Glint database

Migrations are goose SQL files embedded in the Go binary. They run on startup, under a lock so that two instances can't migrate at once. Models are hand-written.

| Table | Holds |
|---|---|
| `users` | Provider, subject ID, email, name |
| `sessions` | User, token hash, expiry |
| `connections` | Connection details, encrypted password, sync status |
| `source_tables` | Schema name, table name, kind, comment, `removed_at` |
| `source_columns` | Table, name, type, nullability, position, primary key position, comment, `removed_at` |
| `source_foreign_keys` | Constraint name, source and target tables, ordered column pairs |

### API (ConnectRPC)

| Service | Methods |
|---|---|
| `SessionService` | `GetCurrentUser`, `SignOut` |
| `ConnectionService` | `TestConnection`, `CreateConnection`, `GetConnection`, `ListConnections`, `UpdateConnection`, `DeleteConnection` |
| `SchemaService` | `GetSchema`, `SyncSchema` |
| `QueryService` | `RunQuery` |

The sign-in redirect and provider callback are plain HTTP endpoints, `/auth/{provider}/login` and `/auth/{provider}/callback`, because they are browser redirects. They, and the list of configured providers at `/auth/providers`, are the only endpoints that work without a session, apart from the `/healthz` health check.

### Website

- **Sign-in:** a button for each configured provider, and a clear message when access is denied.
- **Connections:** list with sync status, plus the add/edit form.
- **Query:** connection picker, schema browser, CodeMirror SQL editor with syntax highlighting and autocomplete from the synced schema, Run/Cancel buttons, and a results table showing row count and run time.

## Acceptance Criteria

- [x] A user can sign in with PocketID, and stays signed in after a page reload.
- [ ] (Postponed) A Google account outside the allowlist is denied, and no user or session is created.
- [x] Every API method rejects requests with a missing, expired, or signed-out session.
- [x] A fresh Glint database is fully migrated on startup, and restarting makes no further changes.
- [x] A user can add a valid connection and see its tables and columns without reloading the page.
- [x] Each connection failure listed above shows its own error, and nothing is saved.
- [x] The stored password is not readable in the Glint database and does not appear in API responses or logs.
- [x] After a column is added and another dropped in the source, "Refresh schema" shows the new one and hides the dropped one.
- [x] If a sync fails, the previous schema is still browsable and the error is shown.
- [x] `SELECT` returns correct results, including nulls and `bigint` values above 2^53.
- [x] `INSERT`, `UPDATE`, `DELETE`, DDL, and multi-statement input are rejected, even when the database user has write access.
- [x] `SELECT pg_sleep(60)` stops at the time limit, and cancelling it earlier ends it in the source database.
- [x] A query returning more than 10,000 rows is cut off and labelled as truncated.
- [x] No source rows are written to the Glint database, NATS, or logs.

Backend criteria are covered by integration tests against a real Postgres, including the oldest supported version, now 10, as the source, and a test OpenID Connect provider. Sign-in with a real PocketID is checked by hand.

## Build Order

Each step is its own branch, and is finished when its tests pass and it works in the running app.

1. (Done) **Foundation:** Go server, Glint database with goose migrations, embedded NATS, ConnectRPC code generation, website shell, Docker image, and local development setup. CI comes later.
2. (Done) **Sign-in with PocketID:** OpenID Connect flow, users, sessions, and the session check on every API method.
3. (Postponed) **Sign-in with Google:** second provider and the allowlist.
4. (Done) **Connections:** password encryption, connection tests with specific errors, and the connections page.
5. (Done) **Schema sync:** background job, catalog queries, and the schema browser.
6. (Done) **Raw SQL:** read-only execution, limits, cancellation, the CodeMirror editor, and the results table.
