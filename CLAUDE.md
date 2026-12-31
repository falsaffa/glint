# Glint

AI-first analytics for small and medium businesses. Single-tenant: one instance per customer.

Read before starting work:
- `docs/principles.md`: the principles that guide Glint, and what it will and won't be
- `docs/specs/`: one file per feature, with acceptance criteria and build order
  - Name new specs by the time they were made, in UTC, never with the next serial number: `20261223153000-saved-views.md`, made with `make spec`. Several branches can then add specs at once without clashing. `001` to `013` keep their names, and `make lint` enforces the rest.
  - Refer to a spec by its title, linked to its file. Don't put a number in its heading.
- `docs/releases/`: what's different in each version, and the pending notes for the next. See its README before writing one
- `docs/help-center/`: how people set up and use Glint's features, one topic per page, listed in its README. Installing Glint is in `self-host/README.md`
- `docs/design-system/`: how Glint looks, one idea per file, tried at `/playground/design`. Read it before changing the UI

## Commands

| Command | Does |
|---|---|
| `make install` | Install dependencies |
| `make dev` | Run everything at http://localhost:1228. The first time, it makes the local encryption key |
| `make sign-in-link email=…` | Print a link that lets a local Admin add a passkey, such as to get back into a Glint set up before passkeys. A new Glint's setup link is printed by `make dev` |
| `make test` | Run all tests (starts throwaway servers: Postgres on 5433 and 5435, and ClickHouse on 1244 and 1245). `make test-backend` and `make test-website` run half each |
| `make test-bigquery` | Test against the real BigQuery, with a service account's JSON key in `GLINT_TEST_BIGQUERY_KEY`. Run it after changing `backend/internal/source/bigquery` or how filters read GoogleSQL. It isn't part of `make check` |
| `make e2e` | Test Glint in a real browser, on ports 1238 to 1242 and 1246 to 1248, so it works beside `make dev`. `make e2e-report` shows the results, and `make e2e-ui` runs tests one by one |
| `make e2e-speed` | Time moving and resizing charts on the busiest dashboard. Also part of `make e2e` |
| `make e2e-repeat` | Run each browser test 10 times, to find any that only pass sometimes |
| `make screenshots` | Check that charts look the same as in their screenshots, in Docker. `make screenshots-report` shows any that differ, and `make screenshots-update` replaces them |
| `make scan` | Look for vulnerable dependencies and committed secrets. Needs the internet. Run it before a release |
| `make check` | Check that the branch has a release note, then run what its changes need of `make lint`, `make test`, `make e2e`, and `make screenshots`, at the same time where they can. What each printed is in `.check/`. GitHub runs it on every pull request |
| `make check-all` | The same, but every check, whatever the branch changed |
| `make lint` | Formatting, types, and static checks |
| `make generate` | Regenerate code and MCP tools after changing `proto/`, the chart config, or `analysis/` |
| `make analysis-accuracy` | Measure how often Analyze's range holds the next value, on made-up charts |
| `make answers` | Measure how much context helps Claude answer right, on a made-up company. It holds 100 conversations with Claude, so ask before running it. `ANSWERS_RUNS=1 ANSWERS_ONLY=customers,sales` runs fewer |
| `make migration name=add_widgets` | Add a migration named by the current time |
| `make spec name=saved-views` | Add a spec named by the current time |
| `make release-note name=saved-views` | Add a pending release note named by the current time |
| `make release version=0.1.0` | Combine the pending release notes into `docs/releases/0.1.0.md`. Only when asked, following `docs/release-process.md` |
| `make image` | Build the Docker image |

## Layout

- `proto/`: API definitions. Never edit the generated code in `backend/gen` or `website/src/gen`.
- `backend/`: Go server. `cmd/glint` wires it together; packages live in `internal/`.
- `backend/migrations/`: goose SQL files, run on startup. Never edit one that has been merged; add a new one.
  - Name new migrations by the time they were made, in UTC, never with the next serial number: `20261222153000_add_widgets.sql`, made with `make migration`. Several branches can then add migrations at once without clashing. `00001` to `00014` keep their names, and a test enforces the rest.
  - Glint applies a migration even when it sorts before one a database already has, so merge order doesn't matter.
  - If a migration needs one from another branch, such as that branch's new table, recreate it after rebasing, so its time comes later. Without that it would run first on a new database, and fail.
- `website/`: React app, organized by feature in `src/features/`. The chart engine is in `src/charts/`. `src/mcp/` is the page that shows a chart in an AI app, built on its own to `dist/mcp/chart.html`.
- `analysis/`: the math behind Analyze, in Rust. `make generate` tests and compiles it in Docker to one WebAssembly file, which the server (`backend/internal/analysis`) and the website (`website/src/charts/analyze`) both run.
- `e2e/`: tests in a real browser. `journeys/` has one file per area, `security/` checks what only a browser can, `visual/` has a screenshot of each kind of chart, `speed/` times a busy dashboard, `answers/` measures how much context helps, and `support/` starts Glint and holds the shared checks.
- `self-host/`: how people run Glint themselves with only Docker, either with its own Postgres and image bucket or alone with theirs. A new setting they need goes in its `glint.env.example`.
- `schemas/`: the published JSON Schema for chart configs. Generated; don't edit.

## Ports

1228 website (and API and MCP on the same origin, so a deployed Glint needs only this port), 1229 API only, 1230 MCP only. `make dev` serves MCP only on 1230. Local development also uses 5432 (Postgres).

## Rules

- Database models and queries are hand-written with pgx. No ORM or model generator.
- UI uses Mantine's components for everything they can do. Only for something niche that Mantine doesn't have, such as a diagram, use the library that's best at that one thing, and say in the spec why it was chosen. So far: CodeMirror for code editors, Mantine's Tiptap editor for documents, ECharts for charts, and React Flow for the schema diagram. What Glint puts inside one, such as a table's box in the diagram, is still made of Mantine's components. Style them all through the theme in `website/src/design/`, following `docs/design-system/`.
- Charts are described by the config in `website/src/charts/config.ts`. Only `compile.ts` and `EChart.tsx` may know about ECharts, and raw ECharts options are never accepted. After changing the config, run `make generate` and add the setting to the form in `website/src/charts/form/`; a test fails if a setting has no field.
- Chart colors come from `useChartTheme`, which has the organization's own, never from `chartThemes` directly. A color from a config goes through `configColor`, since it can be `"positive"` or `"negative"`. See `docs/specs/012-chart-colors.md`.
- Everything Glint says about a chart's numbers, such as a trend line or a range, is worked out in `analysis/`, never again in Go or TypeScript. It gives numbers and says how to read them, and draws no conclusions: never that values are increasing, unusual, or good or bad. After changing it, run `make generate` and `make analysis-accuracy`, and keep the ranges within the limits in `docs/specs/20261225115311-simpler-analyze.md`. When a chart can't draw a line from Analyze, only the Analyze tab says so: never warn on the chart.
- Charts never sum, drop, or fill in data silently. Text from data or configs goes into text nodes or the canvas, never HTML.
- `/playground/charts` and `/playground/design` are public, so they must never call the API.
- Made-up chart data and examples live only in `website/src/charts/samples/`. The gallery at `/playground/charts`, the tests, and the screenshots all use them, and a test fails if a type of chart has no example.
- The Glint database is the source of truth for background jobs. The embedded NATS keeps nothing across restarts.
- Every API method needs a session: register new services on the `rpc` mux in `backend/internal/server/server.go`. Never log session tokens.
- MCP tools are made from `proto/`: every method needs a comment, which AI apps read, and an `mcp` option with its effect or why it's hidden. If AI apps need something more, add it to the API, not to `backend/internal/mcpserver`. See `docs/specs/010-mcp.md`.
- AI apps show Glint's own charts, with the tools marked `view: MCP_VIEW_CHART` in `proto/`. Their page, from `website/src/mcp/`, runs in the app's sandbox: it must stay one file that loads nothing, not even from Glint, and can't use WebAssembly. What only the page needs goes in the result's `_meta`, which the app's model doesn't read. See `docs/specs/20261223221943-charts-in-ai-apps.md`.
- An AI app acts as the person who connected it, with their current role and access. Methods that change who has access, and all of Settings, stay hidden from AI apps. Admins turn MCP on or off in Settings › AI, which is checked on every request.
- AI apps can read and add connections, but never change or delete them. No other method that takes or returns a password or token may be exposed over MCP.
- Glint never stores passwords. People sign in with passkeys, through go-webauthn in `backend/internal/auth`, or with the OpenID Connect providers that Admins add in Settings › Sign-in (`backend/internal/idp`), whose client secrets are encrypted like connection passwords. They join by invitation, through SCIM from a provider an Admin lets add people, or as the first Admin with the setup link from `glint setup-link`. Providers deactivate people through SCIM (`backend/internal/scim`), whose tokens are stored only as hashes. It deactivates people only through the settings store, so the last-Admin rule holds.
- Email goes only through the `Mailer` in `backend/internal/email`, with the mail server that Admins set up in Settings › Email. Its password is encrypted like connection passwords, never returned, and never used for another server than the one it was entered for. Email that holds a link is sent at once and never stored. What's under the bell isn't emailed. See `docs/specs/20261226125459-email.md`.
- Glint is the OAuth authorization server for AI apps (`backend/internal/appauth`): people approve an app at `/apps/authorize`, and its tokens are opaque and stored only as hashes. The website still uses session tokens.
- All access to a customer's database goes through the Glint server, and only the packages in `backend/internal/source` connect to it. Nothing else may, least of all the browser, and no API may return a stored password.
- A filter's value reaches a query only as a parameter. A MongoDB pipeline has no parameters of its own, so `backend/internal/filters` writes a `{"$glintParam": 1}` placeholder, which `backend/internal/source/mongodb` replaces with a typed BSON value after reading the pipeline, never as text. The one exception is a time grain's unit, such as the month in `date_trunc('month', created_at)`, ClickHouse's `toStartOfMonth(created_at)`, or MongoDB's `$dateTrunc`: `backend/internal/filters` writes one of its own fixed words for it, never text from a request. A time grain is found and switched on like a filter, and Glint offers none where another unit could give a chart that's wrong without looking wrong. See `docs/specs/20261225152618-time-grain.md`.
- Run users' queries, SQL or MongoDB pipelines, only with a `source.Database`'s `Query`, which keeps them read-only. Never use pgx's simple protocol (`PgConn.Exec`) for SQL, and run a pipeline only after `backend/internal/pipeline` has read it, which refuses stages that write.
- Only so many queries run at once on a customer's database, however many people ask. Inside `backend/internal/connections`, read one only with the `Store`'s `query` or `readSchema`, which wait for their turn; a test fails otherwise. See `docs/specs/20261225143748-limit-database-queries.md`.
- Everything people can make and open is searchable. A new table must be added to `backend/internal/search/kinds.go`, as a kind or as not searched with a reason; a test fails until it is. See `docs/specs/013-search.md`.
- To tell people something happened, call `backend/internal/notify` in the same transaction as the change. Anything that adds a user, or changes someone's role, groups, or whether they're active, must tell the admins. See `docs/specs/20261223191022-notifications.md`.
- Anything that changes something records it with `audit.Record` (`backend/internal/audit`) in the same transaction. Opening content and running queries must never wait for the audit log: they leave a note with an `audit.Writer`, which saves it in the background. Queries are noted where they run, in `connections.Service`. Every new API method goes in `backend/internal/auditlog/methods.go`, with what it records or why it doesn't, and every new action gets words in `website/src/features/audit/wording.tsx`. See `docs/specs/20261225123243-audit-log.md`.
- Context is where the organization's definitions live (`backend/internal/contexts`, and `website/src/features/context`). A metric is stored with its own chart, never with a value. Charts, dashboards, and documents attached to an entry are its own copies, never links, and change only inside it. A chart that a document links to is copied too, and so are its images. See `docs/specs/20261226211745-context-attachments.md`. An entry's words are for everyone, and its queries and tables only for those who can query their connection. An entry is the organization's, or one person's own (`owner_id`), which only they and their AI apps get; admins can read it on the website. Only admins change what holds for everyone, on the website or by approving a suggestion through an AI app that they gave the `review` permission. AI apps can't change the organization's entries in any other way. Removing one archives it, and only an admin on the website can delete it for good. Conditions are looked for in queries only by `backend/internal/filters`, which stays silent when it isn't sure. On MongoDB, a segment is a `$match` condition on one collection. Words that AI apps look up and nobody has defined are counted for admins, never with the question or its query. See `docs/specs/20261224090028-context.md`.
- Glint isn't a data warehouse. Keep rows from a customer's database only for a purpose that helps the people using Glint, set out in a spec that says where they're kept and for how long, and never just because they pass through. So far that's one thing: dashboards' results, in memory, for at most 24 hours. See `docs/specs/20261225155221-cache-dashboard-results.md`. Never log rows, queries (SQL or pipelines), or filter values, and keep the MongoDB driver's command logging off, since commands carry both. The audit log keeps queries and filter values, which can quote a row, in Glint's own database, and only while an Admin has **Record every query** on.
- The website loads nothing from other addresses, and its Content-Security-Policy (`backend/internal/server/headers.go`) enforces that. Don't loosen it to make something work without asking.
- Developing Glint needs no secret from anyone. `dev.env` holds only made-up values for services on the computer itself. The local encryption key is made on the first `make dev` and kept outside the repo. Any other secret comes from the environment of whoever runs the command. Never commit one.
- Every branch adds a release note, made with `make release-note`, or updates the pending one it continues. It says what's different for the people who use or run Glint, and is written for the public: no customers, people, or internal addresses. Changes they wouldn't notice are `internal`. See `docs/releases/README.md`.
- Each build step gets its own branch, which reaches `main` only through a pull request on GitHub: never commit, merge, or push to `main` directly. `make check` must pass before the pull request is opened. A branch that builds on another has that branch as its base. The description says what changed and why, that `make check` passed, and any end-to-end test changed or removed, and why. Claude opens pull requests through GitHub's API, with the sign-in `git push` uses, never printing its token, and never merges one: the owner does, on GitHub, with a merge commit, after approving anyone else's. GitHub runs `make check` on every pull request too (`.github/workflows/check.yml`), and it must pass before merging. A version's tag, which only the owner makes, runs `.github/workflows/release.yml`, which publishes Glint's image and the GitHub release. `scripts/needed-checks.sh` chooses which checks a changed file needs: when a test starts to read a file from another folder, add that file there, and to the job's `sparse-checkout` in the workflow. Don't add other CI without being asked. See [Pull requests and releases](docs/specs/20261231092634-pull-requests-and-releases.md).

## End-to-end tests

The tests in `e2e/` protect what already works, so they aren't adjusted to fit new code. See `docs/specs/20261223075200-end-to-end-tests.md`.

- A feature isn't done until its main journey has an end-to-end test. Extending a feature extends its tests, in the same branch.
- A fixed bug adds a test that failed before the fix. Adding tests is always fine.
- Change an existing test only if this branch deliberately changes the behavior it checks. A branch that changes the Browse page updates the Browse tests, and no others.
- Remove a test only when its feature is removed, or changed so that the test no longer applies. Cover the new behavior in the same branch.
- If a test fails and this branch wasn't meant to change what it checks, the code is wrong: fix the code, not the test.
- Never get a test to pass by skipping it, weakening or deleting a check, raising a timeout, retry count, or speed limit, ignoring an error, or replacing a screenshot. This includes the shared code in `e2e/support/`.
- Run `make screenshots-update` only when the branch means to change how those charts look, and show each before and after in the summary.
- If a test itself seems wrong or flaky, say so and ask before changing it. Fix the cause on a branch of its own, still checking the same behavior.
- When a branch changes or removes an existing test, list each one and why in the summary. `make e2e` lists the files.
