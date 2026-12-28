# BigQuery connections

Status: Built

## Goal

An admin can connect Glint to Google BigQuery with a service account key, by choosing its JSON file or pasting what's in it. After that, everything that works on a Postgres connection works on this one: the schema, SQL, charts, filters, dashboards, access, and AI apps.

BigQuery differs from Postgres in two ways that shape this spec. It speaks its own SQL, called GoogleSQL, which matters because Glint reads SQL to find filters. And it charges for the data each query reads, so a careless query costs money rather than only time.

## Requirements

### Adding a connection

- **Add connection** first asks which kind: Postgres or BigQuery. The kind can't be changed later, since charts' SQL is written for it.
- A BigQuery connection has these fields:

| Field | Notes |
|---|---|
| Name | As for Postgres |
| Service account key | A JSON file, or its contents pasted in |
| Project | Where queries run and are billed. Filled in from the key, and can be changed |
| Most data one query can read | In GB. Starts at 100 GB, and can be emptied for no limit |
| Time zone | As for Postgres |

- **The key** is one box: paste into it, drop a file on it, or click **Choose file**. Glint reads the file in the browser and sends its contents only with **Test connection** and **Save**.
- Once the box holds a valid key, the box is replaced by the service account's email and a **Replace** button, so the key doesn't stay on screen.
- What isn't a service account key is refused with what's wrong: not JSON, a different kind of Google credential, or a missing part.
- When editing, the form shows the service account's email. The key is kept unless it's replaced.
- The form explains how to make a service account that can only read, with its two roles: **BigQuery Job User** on the project, and **BigQuery Data Viewer** on the project or on only the datasets Glint should see. It mentions that some Google organizations block making keys, and that their Google Cloud admin can allow it.
- **Test connection** and **Save** tell these apart: Google refused the key, the project doesn't exist or can't be reached, the BigQuery API is off, the account can't run queries, and Glint can't reach Google. An account that can't see any datasets gets a warning rather than an error, and so does one that can change data.

### Keeping the key secret

- The key is stored encrypted, like a Postgres password. No API returns it, and it's never logged. The account's email and the project aren't secret, and are shown wherever a Postgres connection's username and database are.
- It's sent to nobody. Glint uses it to sign requests for short-lived tokens from Google.
- A key file also says which address to get tokens from. Glint ignores that and always uses Google's own, so a doctored file can't point Glint at another server. Only the `service_account` kind is accepted, because others can name addresses and files for Glint to read.

### Schema

- Datasets appear as schemas, with their tables, views, materialized views, external tables, and snapshots, their columns, types, descriptions, and any primary and foreign keys.
- It lists the datasets of the connection's project that the account can see. Tables in other projects, such as Google's public datasets, can be queried by their full name but aren't listed.
- **Fields inside a record** are listed under their full name, such as `device.category`. A repeated record is one column with its whole type, since its fields can't be used without `UNNEST`.
- **Daily tables**, such as the `events_20261201`, `events_20261202`, … that Google Analytics makes, are listed once, as `events_*`, with the newest one's columns. Otherwise a year of Analytics would be 365 tables.
- Reading the schema uses BigQuery's metadata, never rows, and isn't billed as a query.

### Running SQL

- One `SELECT` at a time, read-only, with Glint's existing limits on time, rows, and size. Only GoogleSQL, not BigQuery's older "legacy SQL".
- A query that would read more than the connection's limit is refused by BigQuery before it runs, at no charge. The message says how much it would have read, the limit, and that selecting fewer columns or a shorter period reads less. `LIMIT` usually doesn't.
- Cancelling also cancels the query in BigQuery. BigQuery may still charge for a cancelled query.
- Errors show BigQuery's message and mark the place in the SQL.
- Values keep every digit. Timestamps are shown in UTC, as BigQuery prints them. Records, arrays, and JSON are shown as JSON, and bytes as Base64.
- The SQL editor highlights, suggests, and formats GoogleSQL, and puts names that need them in backticks.

### Charts and filters

- Every chart type works, and Glint knows which BigQuery types are dates and numbers.
- Glint finds the same kinds of filters as in Postgres, in the same places: dates, text, numbers, and true or false. It reads GoogleSQL's own ways of writing them, such as `DATE_SUB(CURRENT_DATE(), INTERVAL 30 DAY)` and `TIMESTAMP_TRUNC(CURRENT_TIMESTAMP(), MONTH)`.
- `DATE_TRUNC(…, WEEK)` starts on Sunday in BigQuery, while Glint's weeks start on Monday. So only `ISOWEEK` and `WEEK(MONDAY)` are read as "This week". Plain `WEEK` is offered as a filter, showing the SQL as written.
- A text filter's list of values comes from the column, as now. That's a query, so it has the same data limit. When it's refused, the person types the values instead.
- Queries in BigQuery's pipe syntax (`FROM … |> WHERE …`) run, but have no filters in this pass, and the Filters panel says so.

### Everything else

- Who can query, dashboard filters, bookmarks, search, and MCP work without changes.
- AI apps can add a BigQuery connection but not change or delete one, as now. The key would become part of the AI conversation, so the tool tells the app to first offer adding it on the website.
- Pages that say "Connect a Postgres database" say "Connect a database".

### Not in this pass

- Signing in to BigQuery as each person, or without a key (Workload Identity)
- Listing other projects' datasets
- External tables stored in Google Drive, such as Sheets, which need wider access than BigQuery
- Showing what a query read or cost
- Filtering daily tables by `_TABLE_SUFFIX`. It's worth adding next for people with Google Analytics.

## Design

### Read-only, in layers

BigQuery has no read-only transaction, so protection comes from:

1. **The token.** Glint runs queries with a token limited to `bigquery.readonly`. Google then refuses every write, even for an account that may do them. Its documentation doesn't promise this, so it was tested (see below), and `make test-bigquery` keeps testing it.
2. **The statement.** The token lets scripts of several `SELECT`s through, so Glint also reads the SQL first and runs only a single `SELECT`. If it can't read it, such as syntax newer than its parser, BigQuery checks it with a free dry run, and Glint goes on only if BigQuery calls it a `SELECT`.
3. **The account.** The form asks for one that can only read.

A read-only token can't cancel a query. Glint gets a second token with the full `bigquery` scope and uses it only to cancel, never with anyone's SQL.

Queries use `jobs.query`, because `jobs.insert`, which Google's Go library uses, is refused with a read-only token. So Glint calls the REST API itself, for the eight requests it needs, and signs in with `golang.org/x/oauth2/jwt`, as Google's own client does. Glint starts a query with a short wait, which returns its job ID, and then polls for results, so there is always something to cancel. BigQuery also gets the time limit, in case Glint stops. It can take BigQuery 15 to 20 seconds to stop a query, so Glint tells the person it's cancelled at once and doesn't wait. Every query is labelled `app: glint`, so its cost can be found in Google's billing.

### What the token test found

Run on December 23, 2026, on a real project, with an account that has full access:

| Tried with the read-only token | Result |
|---|---|
| `INSERT`, `UPDATE`, `DELETE`, `MERGE`, `TRUNCATE`, and creating, altering, or dropping tables, views, functions, and datasets | Refused |
| Writes inside a script, `EXECUTE IMMEDIATE`, or a stored procedure | Refused |
| `GRANT`, `LOAD DATA`, `EXPORT DATA` | Refused |
| `SELECT`, listing datasets and tables, following a job, dry runs | Allowed |
| Several `SELECT`s in one script | Allowed, so Glint has to refuse it |
| `jobs.insert` and `jobs.cancel` | Refused |

- The table was unchanged afterwards. With a full token, the same account could do nearly all of these writes. `LOAD DATA` and `EXPORT DATA` pointed at a bucket that doesn't exist, so for those two only the read-only refusal was seen.
- A dry run says what kind of statement it is, even for a write, so layer 2 works.
- A query over the data limit is refused, and the error says how much it needs.
- A date sent to a `DATETIME` column works. A `TIMESTAMP` column needs a timestamp, and a `DATE` column refuses one.
- Asking which permissions the account has on a table works with the read-only token. That's how the form can warn that an account can change data.

### One interface, two databases

`backend/internal/source` stays the only code that reaches a customer's database. Its functions, `Test`, `ReadSchema`, and `Query`, become an interface, with `source/postgres` and `source/bigquery` behind it. Nothing outside asks which kind it is, except the connection form and the two places below.

Query parameters are the main change underneath. Today Postgres says what type each parameter has, as an ID of its own. BigQuery wants the types up front, so `filters` will use type names that both understand. For BigQuery, the type comes from:

1. the column in the synced schema;
2. otherwise the SQL: a column compared with `CURRENT_TIMESTAMP()` is a `TIMESTAMP`, since BigQuery doesn't mix those. One compared with `CURRENT_DATE()` can be a `DATE` or a `DATETIME`, so that settles it only for a period of whole days;
3. otherwise dry runs, which are free, that try `DATE`, `TIMESTAMP`, and `DATETIME` all at once. This is mostly for a CTE's columns.

If none fits, the run fails and names the filter, as it does now.

### Reading GoogleSQL

`backend/internal/filters` uses Postgres's parser throughout, so this is the largest part of the work. It splits into what's shared (periods, values, names, and rewriting) and a reader for each dialect.

The parser is [`goccy/go-googlesql`](https://github.com/goccy/go-googlesql): Google's own GoogleSQL parser, translated to Go. I tried it before writing this:

| | Result |
|---|---|
| Accuracy | Exact start and end of every condition, with comments and accented letters. Reads `QUALIFY`, pipe syntax, and unquoted names with dashes |
| Speed | About 0.4 ms for a query with a CTE and four conditions. 1,600 small queries from 8 threads took 0.2 s without errors |
| Docker image | Still `CGO_ENABLED=0` on the same base. The server grows by roughly 60 MB, or 12 MB compressed |
| Memory | About 60 MB, only once a BigQuery query is read. Loading takes 20 ms |
| Build | The first build takes about 1.5 minutes and up to 6 GB of memory, on this Mac. Later ones use the cache |

It empties its language settings after one use, so each parse needs new ones. Without them it wrongly refuses `QUALIFY`. A test covers this.

It has one main maintainer, who also makes the BigQuery emulator that uses it. If it's ever abandoned, filters stop learning new syntax, but queries still run. The alternatives need C in the build, or a hand-written parser, which spec [005](005-chart-filters.md) already ruled out.

### Glint database

One migration on `connections`:

- `kind`, `postgres` or `bigquery`, with existing rows as `postgres`
- `project`, `service_account`, and `max_query_bytes` (null for no limit), for BigQuery
- `host`, `port`, `database_name`, `username`, and `ssl_mode` may be null, with a check that each kind has its own
- `password_encrypted` becomes `secret_encrypted`, and holds the password or the key

The schema tables already fit.

### API

- `Connection` and `ConnectionInput` get a `kind`. Unset means Postgres, so existing AI apps keep working.
- `Connection.bigquery` has the project, the service account's email, and the data limit. `ConnectionInput.bigquery` has the project, the limit, and `service_account_key`, which is empty when editing to keep the stored one.
- Changing the project doesn't need the key again, unlike a Postgres host, since the key only ever works with Google.
- The rest of the API is unchanged. Result columns have BigQuery's own type names in lowercase, such as `int64`, `timestamp`, and `datetime`.

### Website

- The form splits into the shared fields and one part for each kind. The key box uses Mantine's `Textarea` and `FileButton`. The key stays in the form and never goes into Redux.
- `dialects.ts` gets `bigquery`. `sql-formatter` has it already. CodeMirror doesn't, so its keywords, types, backticks, and `#` comments are defined there.
- `resolve.ts` adds BigQuery's date and number types to its lists.

### Testing

`make test` can't reach BigQuery, so the Go tests and the browser tests use a small stand-in for its REST API, `backend/internal/source/bigquery/bigquerytest`. The browser tests point Glint at it with `GLINT_BIGQUERY_TEST_URL`, which only takes an address on the same computer. It proves how Glint behaves, not how Google does. A second set of tests runs against a real project with `make test-bigquery`, and skips itself without a key. Its key comes from `GLINT_TEST_BIGQUERY_KEY`. It covers what only Google can answer: the read-only token, cancelling, the data limit, and errors.

## Build Order

Each step is its own branch.

1. (Done) **Test the token.** Google refuses writes with a read-only token, so queries need no extra dry run.
2. (Done) **Room for two.** The interface, the migration, and shared parameter types, with Postgres working exactly as before.
3. (Done) **Connecting.** The key, the form, the connection test, and the schema.
4. (Done) **Querying.** Running, limits, cancelling, errors, the editor, and charts. BigQuery is usable from here, without filters.
5. (Done) **Filters.** The GoogleSQL reader, and lists of values.

### Notes for building

Found while testing, and easy to lose:

- **Parser setup** (`go-googlesql` v0.4.0). Call `Init` once. For each parse, make new `LanguageOptions`, call `EnableMaximumLanguageFeatures`, enable the features `Qualify`, `AllowDashesInTableName`, and `Pipes`, call `EnableReservableKeyword("QUALIFY", true)`, and give them to new `ParserOptions`. `ParseStatement` refuses several statements by itself. Every node's `Location` gives its start and end in bytes.
- **Parentheses** around a column, as in `((o.status)) IN (…)`, are inside the condition's location but not the column's.
- **Tokens** come from `https://oauth2.googleapis.com/token`, with a JWT signed by the key, for the scope `https://www.googleapis.com/auth/bigquery.readonly`, or `https://www.googleapis.com/auth/bigquery` to cancel.
- **`jobs.query`** needs `useLegacySql: false`. With `timeoutMs: 500` it returned the job ID after about 1.2 seconds. Results then come from `jobs.getQueryResults`. Cancelling and following a job need its location too.
- **Timestamps** need `formatOptions.timestampOutputFormat: ISO8601_STRING`. Otherwise they arrive as floating-point seconds.
- **Values** arrive as text, with older type names: `INTEGER`, `FLOAT`, `BOOLEAN`, and `RECORD`. An array has the mode `REPEATED`. Records and arrays arrive as nested `f` and `v` objects without field names, which come from the schema. `NUMERIC '1.10'` arrives as `1.1`.
- **Errors** end with their place, as `at [line:column]`. A cancelled or timed-out query answers with HTTP 499 and the reason `stopped`. One over the data limit has the reason `bytesBilledLimitExceeded`.
- **Listing datasets** with `all=true` includes a hidden one, starting with `_`, that BigQuery keeps cached results in. Leave it out.

## Acceptance Criteria

- [x] An admin can add a BigQuery connection by choosing a key file, dropping it, or pasting it, and sees its tables without reloading.
- [x] Each problem with a key, project, or access shows its own message, and nothing is saved.
- [x] The key isn't readable in the Glint database, and isn't in API responses, logs, or Redux. A key file with another token address never makes Glint contact it.
- [x] Editing keeps the key unless it's replaced.
- [x] Datasets, nested fields, and daily tables are listed as described.
- [x] A `SELECT` returns correct results, including nulls, `INT64` above 2^53, `NUMERIC`, timestamps, records, and arrays.
- [x] Writes, scripts, and several statements at once are refused against a real project, with an account that may write.
- [x] A query over the data limit is refused at no charge, and the message says how much it would read.
- [x] Cancelling, and the time limit, stop the query in BigQuery.
- [x] Every chart type works on BigQuery results.
- [x] Date, text, number, and true or false filters work on charts and dashboards, for `DATE`, `DATETIME`, and `TIMESTAMP` columns, inside CTEs and subqueries.
- [x] `DATE_TRUNC(…, WEEK)` isn't shown as "This week".
- [x] Someone without Can query on the connection can't query it or read its schema.
- [x] An AI app can add a BigQuery connection and query it, but can't change or delete it.
- [x] Everything on a Postgres connection works as before, and all existing tests pass.

## Decisions

- Each query can read up to 100 GB to start. At Google's usual $6.25 per TB, that's at most about 60 cents a query, and the first TB each month is free. It's a limit for each query, not a budget: a dashboard with 20 charts runs 20 queries. BigQuery's own quotas can cap the total.
- Filters came last, in step 5.
- Tests against a real project use a key that whoever runs them supplies. Their dataset is kept between runs, and tests change nothing else in the project.
