# 005: Chart Filters

Status: Built

## Goal

When a chart's SQL already filters by time, such as `WHERE created_at >= '2026-01-01'`, anyone looking at the chart can change that time period without opening the SQL and without changing the saved chart.

Glint finds these conditions in the SQL itself. Nobody has to write placeholders such as Metabase's `{{filter}}`, so plain SQL that runs anywhere stays plain SQL. The chart's owner chooses which of the conditions Glint finds become **Chart Filters** and names them. A Chart Filter's value can then be changed for one viewing, and later for one document, alert, or scheduled report, while the chart keeps its own value.

The server finds and changes the conditions. It has to, because alerts and scheduled reports will run charts with no browser present. The website asks the server instead of parsing SQL itself, so the two can never disagree.

## Scope

1. Finding the time conditions in a query's SQL, at any level: the main query, CTEs, subqueries, and the parts of a `UNION`.
2. Changing a condition's time period when the query runs, with the new value always sent as a query parameter.
3. A filter bar on the Query page that shows a chart's filters and changes their values for the current viewing.
4. Saving Chart Filters with a chart: which conditions they change, and their names.
5. `RunChart`, which runs a saved chart with filter values on the server. Documents, alerts, and scheduled reports will use it.
6. A time zone for each connection, which says what "today" and "this month" mean for its data.

### Not in this pass

- Filters on anything except time. The design leaves room for text filters such as `status = 'paid'` and number filters, which come next. See "Later".
- Adding a condition the SQL doesn't have. A chart with no time condition can't be filtered by time yet.
- Writing a new value into the SQL as the chart's own value. To change the saved period, the owner edits the SQL.
- Documents, alerts, and scheduled reports themselves
- Permissions on who can change filters. Everyone who can see a chart can change its filters for their own viewing.

## Words

- A **condition** is one comparison in the SQL, such as `o.created_at >= '2026-01-01'`.
- A **filter target** is the set of time conditions on the same column in the same `WHERE`, such as `created_at >= '2026-01-01' AND created_at < '2026-02-01'`. Glint offers each target as one possible filter.
- A **Chart Filter** is a target the owner has turned on and named, such as "Order date". It can change more than one target. For example, one "Order date" filter can set the same period on an `orders` CTE and a `refunds` CTE.
- A filter's **written value** is what the SQL says now. A **filter value** replaces it for one run.

## Finding Conditions

### What counts

A condition is offered as a time filter when all of these are true:

- It compares a column, or a simple expression of one column, with a time value. `o.created_at`, `created_at::date`, and `date_trunc('day', created_at)` all count as the column side.
- It uses `=`, `<`, `<=`, `>`, `>=`, or `BETWEEN`, with the column on either side.
- The time value is one of these:
  - a date or time literal: `'2026-01-01'`, `DATE '2026-01-01'`, or `'2026-01-01 09:00'::timestamptz`
  - the current time: `now()`, `current_date`, `current_timestamp`, or `localtimestamp`
  - the current time with an interval added or subtracted, or truncated: `now() - interval '30 days'` or `date_trunc('month', current_date)`
- It's one of the conditions joined by `AND` at the top of a `WHERE`, a `JOIN … ON`, or a `HAVING`. A condition inside `OR`, `NOT`, or `CASE` isn't offered, because changing it would change what the rest of the expression means.

A plain string such as `'2026-01-01'` counts as a time value only when it reads as a date or a time, or when the column is a `date`, `timestamp`, or `timestamptz` column in the synced schema. Glint resolves table aliases against the `FROM` clause to find the column's type. When it can't, it relies on the literal alone.

Not offered in this pass: `IN` lists of dates, values with a subquery in them, `extract(year from created_at) = 2026`, numbers holding Unix times, and comparisons with a subquery or another column.

### Where it is

Each target says where it is, in words a person can follow: "main query", "CTE `recent_orders`", "subquery in `FROM`, line 12", or "second part of the `UNION`". Two targets on the same column in different places are different targets, and the owner chooses between them. Usually only one of them should change.

### Reading the written value

Glint reads each target's written value into a time period:

| SQL | Shown as |
|---|---|
| `created_at >= '2026-01-01'` | Since Jan 1, 2026 |
| `created_at > '2026-01-01'` | After Jan 1, 2026 |
| `created_at >= '2026-01-01' AND created_at < '2026-02-01'` | Jan 1 – Jan 31, 2026 |
| `created_at BETWEEN '2026-01-01' AND '2026-01-31'` | Jan 1 – Jan 31, 2026, including all of the 31st when the column is a date |
| `created_at >= now() - interval '30 days'` | Last 30 days |
| `created_at >= date_trunc('month', current_date)` | This month |
| `created_at = '2026-01-01'` | On Jan 1, 2026 |

When a written value is something Glint can't put into words, such as `current_date - extract(dow from current_date)::int`, the target is still offered and shows the SQL as written. The filter can still be given a new value.

### When the SQL can't be read

Glint uses the PostgreSQL parser itself (see "Design"). Some SQL can't be read by it, such as syntax newer than its version, or a typo. In that case no filters are found and the Filters panel says why. The query still runs exactly as written. A filter value is never dropped silently: if it can't be applied, the run fails with a message that names the filter.

## Changing a Value

### Values

A time filter's value is one of these:

- **All time:** no time condition
- **Between** two dates or times
- **Since** a date or time
- **Before** a date or time
- **Last** N days, weeks, months, quarters, or years: from that long before now, onward, as `created_at >= now() - interval '30 days'` is
- **This** day, week, month, quarter, or year: the whole of the current one
- **Previous** day, week, month, quarter, or year: the whole of the one before

A period always starts at its first moment and ends just before the moment after it. "Jan 1 – Jan 31" means from midnight on Jan 1 up to, but not including, midnight on Feb 1. Weeks start on Monday.

Relative values such as "Last 30 days" are worked out on the server each time the chart runs, using the connection's time zone. A scheduled report sent every Monday with "Previous week" always covers the week before it ran.

### How the SQL changes

The server rewrites the SQL for one run, and the rewritten SQL is never saved. For each target it:

1. replaces the first of its conditions with a new condition built from the column side, written as it is in the SQL, and parameters: `(o.created_at >= $1 AND o.created_at < $2)` for "Between", `(o.created_at >= $1)` for "Since", and `TRUE` for "All time";
2. replaces its other conditions with `TRUE`.

```sql
-- As written
WHERE o.created_at >= '2026-01-01' AND o.created_at < '2026-02-01' AND o.status = 'paid'
-- With "Last 30 days"
WHERE (o.created_at >= $1) AND TRUE AND o.status = 'paid'
```

The rest of the SQL stays exactly as written, character for character. Values are always sent as parameters, never written into the SQL, so a value can't change what the query does. Postgres works out each parameter's type from the column it's compared with. The server asks Postgres for those types before running, and sends each value in the matching form:

| Column type | Value sent |
|---|---|
| `date` | a date, such as `2026-11-21` |
| `timestamp` | the time on the clock in the connection's time zone |
| `timestamptz` | the moment, with its offset |

The rewritten query still runs only through `source.Query`, read-only. SQL that already uses parameters such as `$1` can't be filtered, and its filters panel says so.

## The Query Page

### Filter bar

A row above the results shows the chart's filters, in both Table and Visualize views, whether the SQL is open or collapsed:

```
│ [⌃] [Run]  24 rows                            [Table | Visualize] │
├───────────────────────────────────────────────────────────────────┤
│ Order date: Since Jan 1, 2026 ▾   Refund date: Last 30 days ● ✕   │  [Filters]
├───────────────────────────────────────────────────────────────────┤
│                              chart                                │
```

- Each filter shows its name and its value, written out in words.
- Clicking a filter opens a picker with common periods (All time, Today, Yesterday, Last 7 days, Last 30 days, and this and the previous week, month, quarter, and year), plus custom Between, Since, Before, and Last N. Choosing a value runs the chart again, cancelling a run still going. Dates are chosen with the browser's own date field, so the picker needs no date library.
- A filter with a changed value is marked, and ✕ puts back the written value.
- Changed values are not changes to the chart. They don't enable Save, and leaving the page doesn't ask for confirmation. They are kept in the page's address, so a link to the page opens the chart with the same values.

### Filters panel

> Replaced by the [Filters tab](20261224083938-filters-tab.md), where every condition starts off, main query included.

The **Filters** button opens a panel that lists every target found in the SQL, by where it is and its written value. Pointing at one highlights its conditions in the SQL. Each target can be turned on as a Chart Filter, given a name, or added to an existing filter, so that one filter changes it as well.

- A new target in the main query starts turned on. Targets anywhere else start off, because changing a CTE's period is often not what the owner wants.
- The default name comes from the column: `created_at` becomes "Created at".
- Glint looks for targets again as the SQL changes, after a short pause in typing. The panel shows when it's working.
- Pointing at a target highlights its conditions in the SQL. The panel opens below its button, over the results, so the SQL stays in view.
- Turning filters on or off and naming them are changes to the chart, and Save saves them.

### When the SQL changes

If an edit removes the conditions a Chart Filter changes, the filter is marked "Not found in the SQL", and the chart can't be saved until it's fixed or removed. If the column is renamed and Glint finds a likely match, the panel offers to move the filter to it. This keeps a saved filter from silently changing nothing.

## Design

### Parsing SQL

The server parses SQL with **libpg_query**, the parser taken from the PostgreSQL source. It reads SQL exactly as Postgres does: quoting, comments, dollar-quoted strings, casts, and odd spacing. Hand-written parsing and regular expressions get these wrong.

The Go binding is **`github.com/wasilibs/go-pgquery`**. It runs libpg_query as WebAssembly inside the Go binary, so the image keeps `CGO_ENABLED=0` and its static base. `pganalyze/pg_query_go` is the same parser through cgo. It's the fallback if the WebAssembly build is too slow or falls behind, and it would need a cgo build stage and a different base image.

The website doesn't parse SQL. It asks the server, which keeps the browser from building SQL and keeps one answer for both. libpg_query also has a WebAssembly build for browsers, about 1.8 MB, if the website ever needs to find filters with no server.

Parsing lives in a new package, `backend/internal/filters`. It's pure functions with no database: `Find(sql, schema) []Target` and `Apply(sql, values) (sql string, params []Param)`. Positions in the parser are byte offsets. The API returns them in Unicode characters, counted from 0, which the website converts for CodeMirror.

### Filter targets

A target is identified by its place in the query and its column side, for example `cte:recent_orders/where` with `o.created_at`. The server encodes this as an opaque `target` string, which the website treats only as a key. When the SQL changes, the same condition in the same place keeps the same target, even if lines move or the value changes.

### Glint database

```sql
-- 00006_connection_time_zone.sql (step 2)
ALTER TABLE connections ADD COLUMN time_zone text NOT NULL DEFAULT 'UTC';
-- 00007_chart_filters.sql (step 4)
ALTER TABLE charts ADD COLUMN filters jsonb NOT NULL DEFAULT '[]';
```

`charts.filters` holds the chart's Chart Filters: id, name, and targets. Every filter is a time filter for now, so there's no kind yet; it comes with the first other kind, and a filter without one is a time filter. It stores no values. A chart's own values are its SQL, and changed values belong to whatever runs the chart. The server checks on every save that each filter's targets are found in the SQL.

The connection form gets a **Time zone** field, chosen from the IANA list and defaulting to UTC. The time zone is only used to work out periods. It doesn't change the session time zone, so results look the same as before.

### API (ConnectRPC)

```proto
service FilterService {
  // FindFilters lists the time conditions in sql that can be filtered.
  rpc FindFilters(FindFiltersRequest) returns (FindFiltersResponse);
}

message FindFiltersRequest {
  string connection_id = 1; // for column types from the synced schema
  string sql = 2;
}

message FindFiltersResponse {
  repeated FilterTarget targets = 1;
  string unreadable = 2; // why the SQL couldn't be read, if it couldn't
}

message FilterTarget {
  string target = 1;              // opaque key
  string place = 2;               // "CTE recent_orders"
  string column = 3;              // "o.created_at", as written
  optional TimeRange written = 4; // unset when Glint can't put it into words
  string written_sql = 5;
  repeated TextRange ranges = 6;  // where its conditions are, for highlighting
}

message TimeRange {
  oneof range {
    AllTime all_time = 1;
    AbsoluteRange absolute = 2; // from, to, or both; each says whether it's included
    RelativeRange relative = 3; // last, this, or previous; count; unit
  }
}

message FilterValue {
  repeated string targets = 1;
  oneof value { TimeRange time = 2; } // text and number filters come later
}
```

- `RunQueryRequest` gets `repeated FilterValue filters`. The editor uses it while the chart has unsaved changes.
- `ChartInput` and `Chart` get `repeated ChartFilter filters` (id, name, targets).
- `ChartService.RunChart(chart_id, repeated ChartFilterValue{filter_id, value})` runs a saved chart's SQL with values. The server reads the SQL and the filters itself, so whatever calls it sends only the chart and the values. The Query page uses it for a saved chart with no unsaved changes, and documents, alerts, and scheduled reports will use it later.
- `source.Query` takes parameters. It still runs one statement through the extended protocol, in a read-only transaction.

### What's stored

Chart Filters store names and targets. Changed values live in the page's address, and later in a document, alert, or schedule. These are values people chose, not rows from the customer's database, and no query results are stored. Filter values aren't logged, and neither is rewritten SQL.

## Later

- **Text filters:** `status = 'paid'` and `region IN ('North', 'South')`. The picker lists the column's values, fetched when the picker opens through `source.Query` with a limit, and never stored.
- **Number filters:** `total > 100`
- **Adding a filter** to SQL with no condition on a column: Glint adds a condition to the right `WHERE`, or wraps the query.
- **Writing a value into the SQL**, so the owner can change the chart's own period from the filter bar.
- **Documents:** a document shows a chart for its own period, such as Q4 2026, and keeps that value with the document. It runs the chart through `RunChart`.
- **Alerts and scheduled reports**, which run charts through `RunChart` with their saved values
- **Linking filters** across the charts on a document, so one date picker changes them all
- Permissions on who can change a filter's value

Since built: the unit that a chart groups time by, such as the month in `date_trunc('month', created_at)`, is found and changed in the same way. See [Time grain](20261225152618-time-grain.md).

## Acceptance Criteria

- [x] The server finds time conditions in the main query, CTEs, subqueries, `UNION` parts, `JOIN … ON`, and `HAVING`, and says where each one is.
- [x] Conditions inside `OR`, `NOT`, or `CASE`, and comparisons with non-time values, are not offered.
- [x] Conditions on the same column in the same `WHERE` are offered as one target, and the written value is put into words. The table of examples above is covered by tests.
- [x] SQL Glint can't read still runs as written, and the Filters panel says why no filters were found.
- [x] A filter value changes only its target's conditions, and the rest of the SQL is unchanged character for character.
- [x] Values are always sent as parameters. A test shows that a value containing SQL is treated only as a value.
- [x] Filters give the right rows on `date`, `timestamp`, and `timestamptz` columns, in a time zone with daylight saving time, across a change of clocks.
- [x] Relative values are worked out when the chart runs, in the connection's time zone.
- [x] The Query page shows a filter bar. Changing a value runs the chart again, doesn't enable Save, and is kept in the page's address.
- [x] The Filters panel lists the targets found, highlights them in the SQL, and turns them on, names them, and adds them to an existing filter.
- [x] One Chart Filter can change targets in more than one place.
- [x] A chart whose filters aren't found in its SQL can't be saved, and the editor says which filter is missing.
- [x] `RunChart` runs a saved chart with filter values without being sent its SQL, and refuses a value for a filter the chart doesn't have.
- [x] A filter value that can't be applied fails the run with a message naming the filter. It's never skipped.
- [x] Filter values and rewritten SQL aren't logged, and no query results are stored.

Finding and rewriting are covered by fixture tests: SQL files with the targets expected, and SQL with values and the SQL expected after rewriting. Integration tests run rewritten SQL against a real Postgres. The pages are checked in a real browser.

## Build Order

1. **Finding:** the parser, `internal/filters` finding targets and reading written values, `FindFilters`, and the fixtures.
2. **Applying:** rewriting, parameters in `source.Query`, relative periods, the connection time zone, and `filters` on `RunQuery`, with the integration tests.
3. **Filter bar:** the filter bar, the time picker, the Filters panel for an unsaved chart, and values in the page's address.
4. **Saving filters:** the migration, filters on charts, the check on save, `RunChart`, and opening saved charts through it.

## Decisions to Confirm

- **The server finds filters and the browser asks it.** You asked for both. This gives the browser the same answer with one parser, at the cost of a round trip after typing. A browser parser can be added later if it's needed.
- **Main-query targets start turned on, and others start off.** Alternatively, everything could start off, or the owner could be asked each time.
- **The time zone belongs to each connection.** Alternatively, it could be one setting for the whole organization, or follow the viewer's browser, though alerts can't do that.
- **The picker uses the browser's date field** (Mantine's `TextInput` with `type="date"`), not `@mantine/dates`, so there's no new dependency.
