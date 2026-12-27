# ClickHouse Connections

Status: Draft

## Goal

An admin can connect Glint to ClickHouse with a host, a username, and a password. After that, everything that works on a Postgres or [BigQuery](20261223090126-bigquery-connections.md) connection works on this one: the schema, SQL, every type of chart, filters, time grains, dashboards, documents, context, access, and AI apps.

It covers ClickHouse that a company runs itself and ClickHouse Cloud, from version 24.8.

ClickHouse differs in four ways that shape this spec:

- **It has its own SQL,** and Glint reads SQL to find filters and time grains. This is the largest part of the work.
- **It rarely refuses a value of the wrong type.** Where BigQuery gives an error, ClickHouse can leave out a day without saying so.
- **Its read-only setting has gaps,** so Glint needs more than one layer.
- **It can hold the same row several times** until it tidies up in the background, so a plain count can be too high.

The uncertain parts were tried on real servers, 24.8 and 26.12, and steps 1 to 3 of the build, testing the parser, connecting, and querying, are done. See [What the tests found](#what-the-tests-found).

## Requirements

### Adding a connection

- **Add connection** offers Postgres, BigQuery, and ClickHouse. As now, the kind can't be changed later.

| Field | Notes |
|---|---|
| Name | As for Postgres |
| Host | As for Postgres. Without `https://`, a port, or a path |
| Port | Starts at 8443, and at 8123 without SSL. It follows the SSL choice until someone edits it |
| Database | Starts as `default`. Tables here can be named on their own in SQL. The schema lists every database the user can read |
| Username | Starts empty |
| Password | As for Postgres. Changing the host, port, or SSL needs it again |
| SSL | **Verify**, which it starts on, or **Disable** |
| Queries at once | As for Postgres, and 8 to start |
| Time zone | As for Postgres |

- **Disable** says what it means: "The password and the data are sent unencrypted. Only use this on a network you trust."
- The form shows the SQL for a user that can only read:

```sql
CREATE USER glint_reader IDENTIFIED BY 'choose-a-password';

-- Repeat this for each database Glint should see.
GRANT SELECT ON shop.* TO glint_reader;
```

- **Test connection** and **Save** tell these apart:

| Problem | What it says |
|---|---|
| Can't find or reach the host, or the certificate isn't valid | As for Postgres |
| Something else answers at this address | "This isn't ClickHouse's HTTP port. It's usually 8443, or 8123 without SSL." What the server answered isn't shown |
| Wrong username or password | "The username or password is wrong." |
| No such database | "There is no database named “shop” on this server." |
| Older than 24.8 | Which version it is, and which Glint needs |
| The user's profile has `readonly = 1` | "This user can't be given a time limit, because its profile has readonly = 1. Set it to 2, or remove it. Glint only reads either way." |
| No answer in time | "The server didn't answer. If it's a ClickHouse Cloud service that was asleep, it's waking up: try again in a minute." |

- It warns, and still saves, when the user can change data, or can't read any table.

### Schema

- Databases appear as schemas, with their tables, views, and materialized views, and their columns, types, and comments. ClickHouse's own `system` and `information_schema` are left out.
- **Left out too:** temporary tables, the hidden `.inner` tables that hold a materialized view's data, and `EPHEMERAL` columns, which can't be read. `ALIAS` and `MATERIALIZED` columns are listed.
- Tables that read from elsewhere, such as from Postgres or S3, appear as foreign tables.
- **Primary keys are shown,** with the key icon that other databases' have. In ClickHouse, a primary key is what the table is sorted by, and several rows can share one. So pointing at it says "Primary key. ClickHouse sorts by it, and rows can share one", and AI apps are told the same. A column counts when it's in the key's expression, such as `created_at` in `toDate(created_at)`. ClickHouse has no foreign keys.
- **Each table has its engine,** such as `ReplacingMergeTree`, since that says whether rows can be there more than once. The schema browser shows it when pointing at a table, and AI apps get it.
- A `Nested` column is listed as its parts, such as `items.price`, as ClickHouse does. A `Tuple`, `Map`, `Array`, or `JSON` column is one column with its whole type.

### Running SQL

- One statement at a time, read-only, with Glint's limits on time, rows, and size. `SELECT`, `WITH`, `FROM … SELECT`, `SHOW`, `DESCRIBE`, `EXISTS`, and `EXPLAIN` run. Nothing else does.
- **`DESCRIBE` works on tables and on queries in parentheses,** and not on table functions such as `url(…)`, which 24.8 then reads from.
- Cancelling, or leaving the page, stops the query in ClickHouse too.
- **`SETTINGS` works** at the end of a query, as in `SETTINGS join_use_nulls = 1`, for any setting except the ones Glint needs for itself: the time and row limits, `readonly`, and how results are sent. Those are refused by name: "Leave out max_execution_time. Glint sets it."
- **`SETTINGS` inside a subquery** is refused: "Move SETTINGS to the end of the query. There it applies to all of it." An admin can allow one setting inside subqueries, with `ALTER USER glint_reader SETTINGS join_use_nulls CHANGEABLE_IN_READONLY`.
- **`WITH TOTALS` and `WITH ROLLUP` both work,** and so does `WITH CUBE`. See [Totals](#totals).
- **`FORMAT` is refused:** "Leave out FORMAT. Glint chooses how results are sent."
- Errors show ClickHouse's message without its codes, version, and copy of the query. A mistake in the syntax marks its place in the SQL. ClickHouse doesn't say where other mistakes are.
- Values keep every digit, up to `UInt256`. Arrays, maps, and tuples are shown as JSON. Dates and times are shown as ClickHouse gives them, in the column's own time zone or else the server's. Bytes that aren't text show as `�`.
- The SQL editor highlights, suggests, and formats ClickHouse's SQL. Counting a distribution's values in SQL works.

### Totals

ClickHouse gives the two kinds of totals differently, and Glint keeps each as it is:

- **`WITH ROLLUP` and `WITH CUBE`** add rows among the others, so they're in the table and on the chart like any row. ClickHouse writes `''`, `0`, or `1970-01-01` for what a row totals over. `SETTINGS group_by_use_nulls = 1` gives NULL instead, which AI apps are told.
- **`WITH TOTALS`** sends one row apart from the others. Results and table charts show it as a last row, set apart and labeled **Totals**. It isn't sorted with the others or counted as a row. Other charts draw only the rows and say "This chart leaves out the row from WITH TOTALS", since drawing it as one more bar would double the sum.
- **If the result was cut off at a limit, there are no totals,** and Glint says so. ClickHouse 24.8 then adds up only the rows it sent: in a test, 3,770 instead of 200,000.

### Charts

- Every type of chart works, and Glint knows which ClickHouse types are dates and numbers, also inside `Nullable` and `LowCardinality`.
- Times with up to 9 decimals of a second are read. Today Glint reads up to 6.
- **`nan` and `inf`:** ClickHouse gives these for an average of no rows and for dividing by zero, where Postgres gives NULL or an error. Charts already refuse them rather than leave them out. The message will say what to do: "“rate” contains “nan”, which comes from dividing zero by zero. Divide by nullIf(…, 0) to leave it empty."

### Filters

Glint finds the same kinds of filters as in Postgres, in the same places, and in `PREWHERE`: dates, text, numbers, and true or false.

- **Periods it puts into words:**

| Shown as | Written as, for example |
|---|---|
| Last 30 days | `>= now() - INTERVAL 30 DAY`, `>= today() - 30`, `>= subtractDays(now(), 30)`, `>= date_sub(DAY, 30, now())` |
| This month | `>= toStartOfMonth(now())`, `>= date_trunc('month', now())` |
| Previous month | `>= toStartOfMonth(now()) - INTERVAL 1 MONTH AND … < toStartOfMonth(now())` |
| This week | `>= toMonday(now())`, `>= toStartOfWeek(now(), 1)` |
| From a date | `>= '2026-01-01'`, `toDate('2026-01-01')`, `toDateTime('2026-01-01 09:00:00')`, `DATE '2026-01-01'` |

- `toStartOfWeek(now())` starts on Sunday, and Glint's weeks on Monday. So it's offered showing its SQL, as BigQuery's `WEEK` is.
- **A name in `SELECT` comes before a column.** In `SELECT toStartOfMonth(created_at) AS created_at … WHERE created_at >= …`, ClickHouse filters by the month, not by the column. Glint reads it the same way.
- **A list of values** comes from the column, as now. `Enum`, `UUID`, `FixedString`, and `LowCardinality` columns take text filters.
- Glint stays silent for `OR`, functions such as `equals(status, 'paid')`, arrays, and SQL that already has parameters such as `{name:String}`, as it does for their equals elsewhere.
- SQL that Glint can't read still runs, and the Filters panel says it has no filters. The most likely cases are `FROM … SELECT` in that order, the tables `format(…)` and `view(SELECT …)`, a table whose name starts with a digit, and `json.^path`.
- Filter values can be up to 128 KB for one filter, which is ClickHouse's limit. Past that, the message says to choose fewer.

### Time grains

As in [Time Grain](20261225152618-time-grain.md), with ClickHouse's ways of writing one:

| Written as | |
|---|---|
| `date_trunc('month', created_at)`, `dateTrunc` | Offered |
| `toStartOfMonth(created_at)`, and those for minute, hour, day, quarter, and year | Offered |
| `toMonday(created_at)`, `toStartOfWeek(created_at, 1)` | Offered, as week |
| `toStartOfInterval(created_at, INTERVAL 1 MONTH)` | Offered |
| `toStartOfWeek(created_at)`, `toStartOfFifteenMinutes(created_at)`, `toStartOfInterval(created_at, INTERVAL 15 MINUTE)` | Offered, showing its SQL |
| `toYYYYMM(created_at)`, `formatDateTime(created_at, …)` | Silent |
| Any grain in a `SELECT` whose `ORDER BY` has `WITH FILL` | Silent. Its step would still be the old unit, so the chart would have made-up gaps |
| A grain whose name is used in a condition or inside something else, as `month` is in `HAVING month > '2026-01-01'` | Silent. ClickHouse lets other parts of a query use a name from `SELECT`, and another unit would change what they mean |
| A grain named in `WITH`, or with a function other than a cast around it, such as `toTimeZone(toStartOfMonth(created_at), 'UTC')` | Silent. The last is an error when the unit gives a date |

All take a time zone, which is kept. A cast around one, such as `toDate(toStartOfMonth(created_at))`, is fine, as now. Units go from second to year, and no finer than a day where the SQL has only days.

Glint changes a grain to the same kind of SQL that it's written in: `toStartOfMonth(created_at)` by week is `toMonday(created_at)`, and `date_trunc('month', created_at)` by week is `date_trunc('week', created_at)`. ClickHouse 24.8 takes a `Date32` in the first kind and not in the second.

### Context and AI apps

- Segments, metrics, notes about tables, and the check for a missing condition work. Checking a segment's condition reads no rows.
- **Counting a segment's rows** counts each row once: Glint reads tables whose engine can repeat rows, such as `ReplacingMergeTree`, with `FINAL`.
- AI apps can add a ClickHouse connection, but not change or delete one, as now.
- **AI apps are told what surprises people who know Postgres:** add `FINAL` for the engines that repeat rows, a `LEFT JOIN` fills in `0` and `''` rather than NULL, a primary key isn't unique, `SETTINGS` goes at the end, and `FORMAT` isn't accepted. It comes with a ClickHouse connection's schema, so other conversations don't carry it.
- Glint's instructions to AI apps say "PostgreSQL databases". They'll say "databases", which BigQuery needs too.

### Everything else

Who can query, dashboard filters, kept results, taking turns, the audit log, bookmarks, search, and notifications work without changes to how they behave.

### Not in this pass

- **`toDate(created_at)` as a time grain.** It's common in ClickHouse, but `created_at::date` isn't offered in Postgres either. It's worth adding next, for all three.
- ClickHouse's own protocol on ports 9000 and 9440, client certificates, SSH keys, and a certificate authority of the organization's own
- Fields inside a `Tuple` or `JSON` column in the schema. Their SQL runs, and they can be filtered
- Showing how much a query read
- Limiting how much one query reads. The time limit covers it, and ClickHouse has quotas of its own

## Design

### What the tests found

Run on December 27, 2026, on ClickHouse 24.8.14 and 26.12.9 in Docker, with an account that may do anything and with one that can only `SELECT`. **ClickHouse Cloud wasn't tested.**

| Tried | Result |
|---|---|
| `INSERT INTO FUNCTION file(…)` with `readonly=2`, on 24.8 | **It wrote the file.** 26.12 refuses it |
| `CREATE TEMPORARY TABLE`, and reading `url(…)`, with `readonly=2` | Allowed on both. `url(…)` can send data to any address |
| The same three, and `remote(…)`, `file(…)`, and `SYSTEM`, with `readonly=1` | Refused on both |
| `KILL QUERY` with `readonly=1` | **Accepted** on both, for an account that may |
| Time and row limits sent in the same request as `readonly=1` | Work, unless the user's own profile is already read-only |
| `SETTINGS` in SQL with `readonly=1` | Refused. **Accepted when the same values are also sent beside the query,** and then `url(…)`, writing files, creating tables, `readonly=0`, and a longer time limit are still refused |
| `SETTINGS` in a subquery, when also sent beside | Accepted, but it then applies to the whole query and **changes the result.** So it's never sent for a subquery |
| `user` and `password` sent beside a query on 26.12 | **They replace the account that was signed in.** 24.8 refuses |
| `WITH TOTALS` | Comes as a separate `totals` in the result, on both |
| Two statements | Refused by ClickHouse |
| `SETTINGS` in a subquery with `readonly=1`, on 26.8 | **Accepted and ignored,** so the result can be wrong without saying so. 24.8 applies it. So Glint refuses it itself |
| `DESCRIBE url(…)` with `readonly=1` | **24.8 reads from the address.** 26.8 refuses |
| `WITH … INSERT INTO` | 26.8 takes it for an insert, though it starts with `WITH`. `readonly=1` refuses it |
| Hanging up during a query | It keeps running, for at least 8 seconds. With `cancel_http_readonly_queries_on_client_close`, it stops within 0.2 seconds |
| An error halfway through a result | Arrives as text inside the result, after a success status. With `wait_end_of_query`, it's a proper error |
| A period sent as a moment, to a `Date` column | **Leaves out that day,** with no error |
| A period sent as a moment, to a `DateTime` column | Right, and still uses the table's index |
| A whole number sent as `Decimal`, to a `UInt64` column | Right, but doesn't use the index. Sent as `Int256`, it does |
| A list sent as `Array(String)` | Works for text, `Enum`, `UUID`, `FixedString`, `IPv4`, and whole numbers |
| 26 filters in 12 queries: found, given a type, and sent as a parameter with their own value | Every one gave the same rows as before, on both |
| 18 ways of writing a time grain, replaced with `date_trunc` | The same groups and counts, on both. Every other unit ran and lost no rows |
| Too many queries at once | Code 202, which Glint waits on and tries again |
| SSL, with a certificate that's trusted, not trusted, and for another name | Works, and the two problems can be told apart |
| Ports 9000 and 9440, and SSL on a port without it | Each can be told apart. 9000 answers in words, without ClickHouse's headers |
| Counting a `ReplacingMergeTree` with one row saved twice | 2, and 1 with `FINAL`. `FINAL` on a plain `MergeTree` is an error |

### Reaching ClickHouse

`backend/internal/source/clickhouse` is a third `source.Database`. It uses ClickHouse's HTTP interface with Go's own HTTP client, as `source/bigquery` does with Google's. Cloud and self-hosted servers both have it, it sends values as text with every digit, and it needs no new dependency. ClickHouse's Go library would turn every value into a Go type, which Glint would have to turn back.

Each query sends:

| Setting | Why |
|---|---|
| `readonly=1` | Refuses writes, and reading from other servers and files |
| `max_execution_time` | Glint's time limit, enforced by ClickHouse |
| `max_result_rows`, `max_result_bytes`, `result_overflow_mode=break` | Stops soon after Glint's limits, which Glint then applies exactly |
| `wait_end_of_query=1` | An error is never taken for data |
| `cancel_http_readonly_queries_on_client_close=1` | Hanging up cancels |
| `default_format=JSONCompact`, with large numbers, decimals, and `nan` quoted | Columns with types, then rows, then any totals apart |
| `log_comment=glint` | Finds Glint's queries in ClickHouse's log |
| The query's own `SETTINGS` | See below |

- **The SQL and filter values go in the request's body,** as a form, never in its address, which proxies write to their logs.
- **The client follows no redirects and uses no proxy settings of Glint's machine,** so the password goes only to the host that was entered.
- **An answer is shown only if it's from ClickHouse,** which marks its errors with a header. Otherwise a connection could be pointed at another server inside the network to read what it says.
- **Waking up:** a ClickHouse Cloud service that's idle takes [tens of seconds](https://clickhouse.com/docs/integrations/language-clients/go/config-reference) to answer. ClickHouse limits the query itself to 30 seconds. Waking up shares the other 30 seconds that a query may already wait for its turn, so the whole stays within the minute after which many proxies give up. `turns.go` passes on how much of that is left. A service that takes longer gives the message above, and has usually woken by the next try.

### Settings

With `readonly=1`, ClickHouse accepts a `SETTINGS` clause only if it changes nothing. So Glint reads the clause at the end of the query and sends the same settings beside it. The SQL isn't changed, and everything that `readonly=1` refuses is still refused. The clause is read from the SQL's tokens, so it also works in SQL that the parser can't read.

- **Only real settings are sent.** ClickHouse takes names such as `user`, `password`, `role`, and `session_id` in the same place, and on 26.12 sending `user` signs in as someone else. So a name is sent only if it's in the server's `system.settings`, which a reader can see, and isn't on Glint's own list. That list has what Glint sets itself, names that HTTP uses, such as `database` and `default_format`, and those that change how SQL or results are read: `dialect`, `extremes`, `output_format_…`, and `format_…`.
- **Settings in subqueries are refused by Glint,** since newer versions accept and ignore them. This includes the first part of a `UNION`. `system.settings` says in the same lookup which ones the user may change, and those are left alone.
- **Numbers are sent as HTTP takes them.** SQL allows `0x10`, `1_0`, and `1e3`, and HTTP only `16`, `10`, and `1000`.
- **Asking for a type and checking a condition** send the same settings as the query itself, since `join_use_nulls` changes types.

### Read-only, in layers

1. **The statement.** Glint reads the SQL's tokens first (`backend/internal/clickhousesql`) and runs only the kinds listed under Running SQL. The first word after comments and parentheses decides, and `INSERT INTO` anywhere is refused. This is what stops `KILL QUERY`, and `DESCRIBE` on a table function.
2. **The setting.** `readonly=1` on every query. A user whose profile has `readonly=2` can't be given 1, so ClickHouse refuses, and Glint sends the query again with 2. Layers 1 and 3 cover the difference.
3. **The user.** The form asks for one with only `SELECT`.

### Sending filter values

ClickHouse wants each parameter's type in the SQL, as in `{glint_1:Date}`, so this works as for BigQuery, with other types:

| Column holds | Sent as |
|---|---|
| `Date`, `Date32` | `Date32`, as a date with no time. It holds every day that both do |
| `DateTime`, `DateTime64` | `DateTime64(6, 'UTC')`, worked out from the connection's time zone |
| Any number, for a whole value | `Int256`, which ClickHouse compares exactly with every kind of number |
| `Decimal`, or a value of more than 15 digits, with decimals | `Decimal(76, n)`, where n is how many decimals the value has |
| Other numbers, with decimals | `Float64`, which is what ClickHouse makes of `1.5` in SQL |
| `Float32` | `Float32`, or nothing is equal to 0.1 |
| `Bool` | `Bool` |
| Text, `Enum`, `UUID`, and others | `Array(String)`, as in `status IN {glint_1:Array(String)}` |

Two kinds of column are wrapped first:

- **A field inside `JSON` or a `Dynamic` column** becomes `toString(props.page)`, since 26.8 refuses to look for one in a list of texts.
- **True or false on a column that isn't a `Bool`,** such as a `UInt8`, becomes `toBool(is_paid)`, where any number but 0 is true. ClickHouse can't use the index for it.

All were tried on 24.8 and 26.8, and the first three rows and text still use the table's index. A `Decimal` column that the table is sorted by doesn't, and doesn't for `total > 2.5` in the SQL either.

**When Glint doesn't know if a column holds dates or times,** as in a CTE, it must ask, since the wrong type leaves out rows silently. It puts `(lower([column]) = '')` in place of the condition and has ClickHouse `EXPLAIN` the query. The query doesn't run. `lower` never takes an array, so ClickHouse always refuses, and says which type it got, such as `Array(Nullable(DateTime))`. Glint takes the first balanced `Array(…)` before "In scope", since the words around it differ between versions. This gave the right type for all 29 kinds of expression tried, on both.

If there's no type in the answer, or it isn't a date or time, the filter fails with a message that names it. Glint never guesses. All of a query's questions are asked in one turn.

An earlier idea, `throwIf(true, toTypeName(column))`, isn't safe: on 26.12 most real queries were explained without ever running it.

### Reading ClickHouse's SQL

The parser has to say where each condition starts and ends, because Glint changes only those characters.

| Parser | |
|---|---|
| [`AfterShip/clickhouse-sql-parser`](https://github.com/AfterShip/clickhouse-sql-parser) | Go, MIT, and active. Every part has a start and an end. Written by hand, so it can differ from ClickHouse. **Glint uses this one** |
| [`ClickHouse/clickhouse-parser`](https://github.com/ClickHouse/clickhouse-parser) | ClickHouse's own, as WebAssembly. It gives the whole tree but no positions, so it can't be used for this. It's the judge in tests |

**How it was tested (step 1).** 170,300 different `SELECT`s from ClickHouse's own tests, and 99 ordinary analytics queries written for this, of which ClickHouse's parser reads 168,359 and 97. Each condition the Go parser found was replaced, by its position, with a marker. ClickHouse's parser then had to see exactly that condition change and nothing else.

| | The bar | The parser alone | With Glint's own code around it |
|---|---|---|---|
| Analytics queries read | All | 83 of 97 | 96 of 97. `FROM … SELECT` isn't |
| ClickHouse's tests read | 95% | 90% | 90.9%, or 95.5% without those that select from `(EXPLAIN …)` |
| Conditions grouped and placed exactly | All | About 87% placed. Ends often miss a `)` or a quote | **All 56,083,** and 2 clauses left alone as unsure |
| Column names placed exactly | | | 43,344 of 43,346. The other two are `NOT BETWEEN`, which are right, but the judge writes them another way |
| Crashes and hangs | None | None on real queries. On 23 million broken ones, one kind of crash, which Go can recover from | The same, and recovered |
| Time for one query | Under 5 ms | 0.005 ms in the middle, 0.5 ms at most | |

It misses the bar for reading ClickHouse's own tests, and that's acceptable: what it can't read gets no filters and still runs. What would do harm, a condition in the wrong place, didn't happen once.

**Glint's code around it** is about 290 lines in the trial, and all of it is needed:

1. **Blank out what the parser can't read and filters don't need,** in a copy of the same length, so that positions still match: `NULLS LAST`, `COLLATE 'en'`, `RECURSIVE`, `MATERIALIZED`, `FILTER (…)`, `AT TIME ZONE '…'`, `FETCH FIRST …`, names after a subquery as in `AS t(a, b)`, and the words `DATE` and `TIMESTAMP` before a string. `IS NOT DISTINCT FROM` and `<=>` become `=`, and `INTERVAL '7 days'` becomes `INTERVAL 7 day`. ClickHouse always gets the original.
2. **Take positions from the SQL's own tokens.** The parser's positions only point to about where a condition is. A condition starts after `WHERE` or its `AND`, and ends before the next `AND` or clause.
3. **Check before offering.** With a marker in its place, the SQL must still read, with the marker as the same one of as many conditions. If not, Glint offers nothing for that clause. Clauses that aren't inside each other are checked together, since checking one at a time took 20 seconds on SQL made to be slow.
4. **Limits,** since SQL comes from people and AI apps: 128 KB, brackets 250 deep, and 500 intervals. The slowest SQL that could be made within them takes 0.3 seconds.
5. **Recover from a crash,** as from SQL it can't read.

**As built,** in step 4: it finds 66,000 conditions in ClickHouse's own tests, and ClickHouse's parser agrees with the place of every one. It reads 91% of those queries, the slowest in 2 ms. In 98 ordinary queries, kept in `clickhousesql/testdata`, a test has ClickHouse check all 191 conditions.

### What changes where

BigQuery made room for a second kind of database. Several places still ask "is it BigQuery?" and take everything else for Postgres, which would now be wrong without an error. They become a choice between three, where an unknown kind fails.

| Where | Change |
|---|---|
| `proto/glint/v1/connection.proto` | `CONNECTION_KIND_CLICKHOUSE`. The host, port, database, username, password, SSL, and queries at once are shared with Postgres, so there's no new message. Verify and Disable are the only SSL modes it takes |
| `proto/glint/v1/schema.proto` | `Table.engine`, and `sql_notes` beside the tables, which only AI apps get. They never see the comments on a result's fields, only those on what they send |
| `backend/migrations` | One migration: `clickhouse` in the three checks on `connections`, and `engine` on `source_tables` |
| `source/clickhouse` | New: connecting, errors, schema, queries, settings |
| `connections/store.go`, `service.go` | Storing, reading, and checking the new kind, and the audit log's words for a changed password |
| `connections/service.go`, `rejectedFilter` | Naming the filter when 24.8 refuses a value that isn't in an `Enum` |
| `clickhousesql` | New: splitting ClickHouse's SQL into tokens, which kinds of statement only read, and its `SETTINGS` |
| `proto/glint/v1/query.proto`, `source.Result`, `connections/service.go`, `mcpserver/convert.go` | The totals row, apart from the rows. The results kept for dashboards hold it too |
| `connections/turns.go` | The limit now applies only to `postgres.Config`. It takes the limit from any source that has one, and passes on how long is left to wait. ClickHouse's "too many simultaneous queries" waits and tries again, as Postgres's does |
| `connections/filters.go` | The list of values, the dialect, and asking for types |
| `connections/context.go` | Checking a condition with `EXPLAIN`, and counting with `FINAL` |
| `filters/clickhouse.go` | New: finding conditions and time grains, and reading what SQL uses, by the same rules as the other two |
| `filters/apply.go`, `reads.go`, `grain.go` | Parameters, quoting, and types for ClickHouse. A time grain can now replace a whole call, since in `toStartOfMonth(…)` the unit is the function's name. Glint writes one of its own fixed functions or words |
| `filters`, finding a table by its name alone | The connection's database, where Postgres has `public` |
| `mcpserver` | The instructions, and a limit of 88 KB for the tools, which stays |
| `website`: `connectionForm.ts`, `ConnectionFormPage.tsx`, `ConnectionsPage.tsx`, `connectionsSlice.ts` | The form, with `ClickHouseFields.tsx` |
| `website`: `dialects.ts`, `clickhouseSql.ts`, `countInSql.ts` | The editor. `sql-formatter` already has ClickHouse, and CodeMirror doesn't. The default schema comes from the connection |
| `website`: `resolve.ts`, `format.ts`, `suggest.ts`, the results table, and table charts | Types, 9 decimals of a second, the message for `nan`, and totals |
| `website`: `SchemaBrowser.tsx` | What a primary key means here, and the engine |
| `CLAUDE.md`, `docs/technical-requirements.md` | The new test servers and ports |

Result columns have short names in lowercase, without `Nullable`, `LowCardinality`, or what's in parentheses, such as `datetime64` and `uint64`. The schema keeps the full type.

### Testing

ClickHouse runs in Docker, so unlike BigQuery it needs no stand-in: the Go tests and browser tests use the real one. `compose.yaml` gets two servers, 24.8 as the oldest supported and 26.8 as the newest long-term release, on ports 1244 and 1245. Each took 300 to 450 MB of memory here, and they answered within seconds. `make test` and `make e2e` start them.

- **Every filter that's found, set to the value it already has,** has to give the same rows as the SQL on its own, on both servers.
- **The parser is compared with ClickHouse's own** in the same way as in step 1, on 98 analytics queries, with the server's `EXPLAIN AST` as the judge. Run it again before taking a new version of the parser.
- ClickHouse Cloud is checked by hand on a trial service, for SSL, waking up, and `SHOW GRANTS` for its default user.

### Notes for building

Found while testing, and easy to lose:

- **Escaping:** a parameter that's a `String` needs `\`, tabs, and line breaks escaped, or it fails. One that's an `Array(String)` needs `\` and `'` escaped once inside its quotes, and nothing more.
- **Form fields** are refused past 128 KB, and `http_max_field_value_size` in the address doesn't change that. It applies to the SQL too.
- **ClickHouse 24.8 puts an error inside an empty JSON result** when the SQL is sent as a form, whatever `http_write_exception_in_output_format` says. `tidy` takes it out.
- **`WITH TOTALS` in a subquery** gives its totals to the whole result if the query around it only selects, and not if it groups.
- **The parser's joins** are a chain, where each holds the condition that joins its own table, not the next one's. A comma after `ON …` puts more tables in the condition's list.
- **Names in quotes** come from the parser with their escapes. `Read` takes them out, or a column such as `` `odd ``name` `` isn't found in the schema.
- **`true`, `false`, and `NULL`** come as names, and newer versions also take `CURRENT_DATE` without parentheses.
- **`toString` of a `FixedString`** leaves out the zeros at its end, so lists of values need nothing more.
- **`FORMAT` and `INTO OUTFILE`** in SQL change the format of the answer. The header `X-ClickHouse-Format` says so, even when the parser can't.
- **`SHOW GRANTS`** works for any user. A role is listed by its name, so follow with `SHOW GRANTS FOR` each one. `SHOW GRANTS FINAL` does both, but not on 24.8. A reader can't see `system.grants` or `system.server_settings`, so Glint can't warn that too many queries are allowed at once.
- **Positions** in syntax errors count bytes from 1, not characters.
- **The Go parser's positions:** `HAVING` has the wrong start and its condition is inside a list of one, a name in quotes leaves out the quotes, and `CASE` has no end. A chain such as `a < 1 = 1` has no column to filter.
- **`date_trunc` can give another type** than the function it replaces, such as `Date32` for `Date`, or `Date` for `DateTime`. The groups are the same.
- **`toStartOfSecond`** refuses a `DateTime`, and `toStartOfWeek` takes a time zone only after its mode. Seconds are the one unit that Glint writes as `date_trunc` in place of a function.
- **`date_trunc` with an hour or finer** refuses a `Date`, and on 24.8 it refuses a `Date32` with any unit.
- **`EXPLAIN`** finds wrong names and types in a condition without reading the table.
- **`FINAL`** goes after the alias: `FROM orders AS o FINAL`.
- **Names given to other names,** each used several times, can stand for more SQL than anyone can wait for. `clickHouseGrains` remembers what it has followed, and `clickHouseReader` stops after 200,000 expressions and gives no hints.
- **Errors** look like `Code: 47. DB::Exception: … In scope SELECT …. (UNKNOWN_IDENTIFIER) (version …)`. The scope repeats the whole query. Codes used: 62 syntax, 81 no database, 159 time limit, 164 read-only, 202 too many queries, 516 sign-in, 691 not in the enum.

## Acceptance Criteria

Connecting:

- [x] An admin can add a ClickHouse connection and see its tables without reloading.
- [x] Each problem in the table above shows its own message, and nothing is saved.
- [x] The password isn't readable in the Glint database, and isn't in API responses, logs, or addresses. Changing the host, port, or SSL needs it again.
- [x] A connection to a server that isn't ClickHouse never shows what that server answered, and a redirect isn't followed.
- [x] Databases, views, materialized views, and columns are listed as described, with each table's engine and primary key, and what a primary key means in ClickHouse.

Querying:

- [x] A `SELECT` returns correct results, including nulls, `UInt64` above 2^53, `UInt256`, `Decimal`, `DateTime64(9)`, arrays, maps, tuples, `nan`, and bytes that aren't text.
- [x] Writes, `KILL QUERY`, `INSERT INTO FUNCTION`, reading `url(…)`, and several statements are refused on both versions, with an account that may do them all.
- [x] Cancelling and the time limit stop the query in ClickHouse.
- [x] An error after the first rows is shown as an error, and never as data.
- [x] `SETTINGS` at the end of a query works, and gives the same result as in ClickHouse's own client. In a subquery, it's refused with what to do.
- [x] `SETTINGS` can't change the account, the time and row limits, or read-only, with `user`, `role`, or any other name that HTTP uses.
- [x] `WITH TOTALS` shows its row apart from the others in results and table charts, other charts say it's left out, and AI apps get it. A result that was cut off has no totals. `WITH ROLLUP` rows are shown and drawn like any other.
- [x] `FORMAT` is refused with what to do.
- [x] No more than the chosen number of queries run at once, counted in ClickHouse.
- [x] Every chart type works on ClickHouse results.

Filters and time grains:

- [x] Date, text, number, and true or false filters work on charts, dashboards, and documents, for each type in the table above, inside CTEs and subqueries, and in `PREWHERE`.
- [x] A period on a `Date` column includes its first day in every time zone, also when the column comes from a CTE.
- [x] A filter on the column a table is sorted by still uses its index, where the same condition in SQL does.
- [x] When ClickHouse's answer doesn't name a column's type, the filter fails with a message, and never runs with a guess.
- [x] A name in `SELECT` that hides a column is filtered as ClickHouse does.
- [x] Each way of writing a time grain can be changed to every unit, and Glint is silent where the table says so.
- [x] `toStartOfWeek(…)` without a mode isn't shown as a week.

Everything else:

- [x] Someone without Can query on the connection can't query it or read its schema.
- [x] Segments, metrics, and hints about a missing condition work, and a segment's count doesn't count a repeated row twice.
- [x] An AI app can add a ClickHouse connection and query it, but can't change or delete it. The tools' descriptions stay under 88 KB.
- [x] Everything on Postgres and BigQuery works as before, and all existing tests pass unchanged.
- [x] Its main journeys have end-to-end tests: connecting, querying and charting, and a dashboard filter with values from a column, a time grain, and an AI app that adds one.

## Build Order

Each step is its own branch.

1. **Try the parser.** Done on December 27, 2026: it's good enough with Glint's own code around it. See [Reading ClickHouse's SQL](#reading-clickhouses-sql).
2. **Connecting.** Done on December 27, 2026. The kind, the migration, the form, the connection test, the schema with engines, and the servers for tests.
3. **Querying.** Done on December 27, 2026. Running, the layers of read-only, settings, totals, limits, cancelling, taking turns, errors, the editor, and charts. ClickHouse is usable from here, without filters.
4. **Filters.** Done on December 27, 2026. Finding them, sending values, asking for types, and lists of values.
5. **Time grains and context.** Done on December 27, 2026. Time grains, segments, metrics, `FINAL`, and what AI apps are told. The check on ClickHouse Cloud is left.

### What's left

- **ClickHouse Cloud,** by hand on a trial service: SSL, waking up, and `SHOW GRANTS` for its default user.
- **The descriptions of the tools for AI apps are almost at their limit,** which a test checks. New comments in `proto/` have to be short, or replace others.
- **A browser test's connection needs a name that sorts after "Sample shop",** such as "Shop events". A new chart starts on the first connection, also in other tests.

## Decisions

- **`SETTINGS` is accepted,** at the end of a query.
- **SSL has two choices,** Verify and Disable, which warns.
- **24.8 is the oldest version.**
- **Primary keys are shown,** with what they mean in ClickHouse.
- **`WITH TOTALS` and `WITH ROLLUP` both work.** It's up to people how they query their data.
- **`nan` still stops a chart,** with better advice.
- **Glint uses the AfterShip parser,** with its own code around it.

Still open: **ClickHouse Cloud hasn't been tried.** It needs a trial account.
