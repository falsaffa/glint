# 008: More Filter Types, and Dashboard Filters

Status: Built

## Goal

Two things, in this order:

1. **Chart Filters for text, numbers, and true/false,** as well as time. Glint already finds time conditions in a chart's SQL (spec 005). It now also finds conditions such as `status = 'paid'`, `region IN ('North', 'South')`, `total >= 100`, and `is_active = true`, and works out which kind each is by itself.
2. **Dashboard filters.** In a dashboard's edit mode, the owner adds a filter, such as a **Date filter**, and links it to any or all of the matching Chart Filters on the dashboard's charts. Anyone viewing the dashboard then changes one value, and every linked chart runs again with it. A dashboard filter only links to Chart Filters of the same kind: a date filter to date filters, a text filter to text filters.

Everything in spec 005 still holds: conditions are found by the PostgreSQL parser on the server, values are always sent as query parameters, the rest of the SQL is unchanged character for character, and nothing from a customer's database is stored.

## Scope

1. Finding text, number, and true/false conditions, and telling their kind.
2. Applying values to them, as parameters.
3. The Query page: a picker for each kind, and the column's values offered for text filters.
4. Dashboard charts keep their Chart Filters, and the dashboard's chart editor can change them.
5. Dashboard filters: adding them, linking them, a filter bar on the dashboard, and running linked charts with their values.

### Not in this pass

- `LIKE`, `ILIKE`, and regular expressions. They come later as a "contains" text filter.
- Adding a condition the SQL doesn't have, as in spec 005.
- Filtering a dashboard by clicking a bar or slice in one of its charts.
- Filters shared between dashboards, or a dashboard filter linked to a chart on another dashboard.
- Permissions on who can change a filter's value.

## Words

- A filter's **kind** is one of **Date** (time, as in 005), **Text**, **Number**, and **True/false**. Every target, Chart Filter, and dashboard filter has one.
- A **dashboard filter** is a filter that belongs to a dashboard and has a name and a kind. It **links** to Chart Filters on the dashboard's charts.

## Finding Conditions

### What counts

The rules in spec 005 for where a condition may be still apply: one of the conditions joined by `AND` at the top of a `WHERE`, `JOIN … ON`, or `HAVING`, in any part of the query, never inside `OR`, `NOT`, or `CASE`. One exception: `NOT is_active` is offered as a true/false condition, because there the `NOT` is the condition itself.

| Kind | Conditions offered |
|---|---|
| Text | `col = 'paid'`, `col <> 'paid'`, `col IN ('a', 'b')`, `col NOT IN ('a', 'b')` |
| Number | `col = 5`, `col <> 5`, `col < 5`, `col <= 5`, `col > 5`, `col >= 5`, `col BETWEEN 1 AND 9`, `col IN (1, 2)` |
| True/false | `col = true`, `col = false`, `col IS TRUE`, `col IS NOT FALSE`, a bare `col`, and `NOT col` |

The column side is a column, or a simple expression of one, as in 005: `o.status`, `lower(o.status)`, and `o.total::numeric` all count. The value side must be a literal: a string, a number, `true` or `false`, or a list of them. Comparisons with another column, a subquery, a function such as `now()`, or a parameter such as `$1` aren't offered.

### Telling the kind

Glint works out each condition's kind by itself, in this order:

1. **The column's type in the synced schema,** when Glint can find it, resolving table aliases against the `FROM` clause as 005 does. `boolean` is true/false. `smallint`, `integer`, `bigint`, `numeric`, `real`, and `double precision` are numbers. `text`, `varchar`, `char`, `citext`, `uuid`, and enum types are text. Dates and times are dates, as now.
2. **Otherwise, the literal.** `true` and `false` are true/false. A number such as `5` or `9.99` is a number. A string that reads as a date or time is a date, as now. Any other string is text.

So `status = '1'` on a `text` column is a text condition, and `amount = '5'` on a `numeric` column is a number condition. When the column's type and the literal disagree in a way Postgres wouldn't accept, the condition isn't offered.

Conditions on the same column in the same place are one target, as in 005: `total >= 10 AND total < 100` is one number target, "10 to under 100".

### Reading the written value

| SQL | Shown as |
|---|---|
| `status = 'paid'` | paid |
| `status IN ('paid', 'refunded')` | paid, refunded |
| `status NOT IN ('void')` | not void |
| `total >= 100` | at least 100 |
| `total > 10 AND total <= 50` | over 10, up to 50 |
| `total BETWEEN 10 AND 50` | 10 to 50 |
| `is_active` or `is_active = true` | true |
| `NOT is_active` or `is_active IS NOT TRUE` | false |

`IS NOT TRUE` also lets nulls through, unlike `= false`. Glint shows the difference: "false or empty".

## Changing a Value

### Values

| Kind | Values |
|---|---|
| Text | **Any**; **is one of** some values; **is not one of** some values |
| Number | **Any**; **equals**; **between** two numbers, each end included or not; **at least**, **over**, **at most**, **under** |
| True/false | **Any**; **true**; **false** |

**Any** means no condition at all, like "All time" for dates.

### How the SQL changes

As in 005: the target's first condition is replaced with a new one built from the column side and parameters, its others with `TRUE`, and nothing else in the SQL changes.

| Value | Becomes |
|---|---|
| Text, is one of | `(o.status = ANY($1))` |
| Text, is not one of | `(o.status <> ALL($1))` |
| Number, between | `(o.total >= $1 AND o.total <= $2)` |
| Number, equals | `(o.total = $1)` |
| True/false | `(o.is_active = $1)` |
| Any | `TRUE` |

Values are always parameters. The server asks Postgres for each parameter's type, as now, and sends the value in the matching form: a text array for `ANY`, whatever the column's own type (enum, `varchar`, or `uuid`), the number as written for number types, and `true` or `false`. A value Postgres can't accept for the column, such as `abc` for a number, fails the run with a message naming the filter. It's never dropped.

## The Query Page

### Pickers

The filter bar works as now. Each filter's picker depends on its kind:

- **Date:** as now.
- **Text:** a choice of **Is one of** or **Is not one of**, above a list of the column's values with a box to search them, to choose one or several. Values can also be typed, for a value that isn't there yet. The choice sits above the list so the list's dropdown never covers it.
- **Number:** the ways above, with number fields.
- **True/false:** Any, True, and False.

### Values offered for text filters

To offer a text filter's values, the server reads them from the customer's database when the picker opens:

```sql
SELECT DISTINCT "status" FROM "public"."orders" WHERE "status" IS NOT NULL ORDER BY 1 LIMIT 500
```

- This works only when the target's column is a plain column of a table in the synced schema. Otherwise, such as for `lower(o.status)`, the picker offers the values written in the SQL, and values can be typed.
- It runs through `source.Query`, read-only, with a short time limit. The server builds the SQL from names in the synced schema, quoted, never from what a person typed.
- If there are more than 500 values, the picker says so and searching still finds typed values.
- The values are shown, never stored or logged.

### Filters panel

> Now the [Filters tab](20261224083938-filters-tab.md).

The panel shows each target's kind next to its place and written value. A Chart Filter can only change targets of one kind, so a target can only be added to a filter of its own kind.

## Dashboards

### Charts keep their filters

A chart copied into a dashboard now keeps its Chart Filters, and the dashboard's chart editor shows the Filters panel, so the owner can add, rename, or remove them there. This replaces 006's rule that filters aren't copied.

Charts already on a dashboard have no filters until the owner adds them in the chart editor.

### Adding a dashboard filter

In edit mode, the dashboard gets an **Add filter** menu: **Date filter**, **Text filter**, **Number filter**, and **True/false filter**. Choosing one adds the filter to the filter bar and opens its settings:

```
┌ Date filter ────────────────────────────────┐
│ Name   [Order date                        ] │
│                                             │
│ Linked to                       [Link all]  │
│ ☐ Revenue by city · Order date              │
│ ☐ Orders per month · Created at             │
│ ☐ Refunds · Refunded at                     │
│                                             │
│ Starts as  [Each chart's own ▾]             │
│                                  [Remove]   │
└─────────────────────────────────────────────┘
```

- **Linked to** lists every Chart Filter of the same kind on the dashboard's charts, by chart and filter name. Filters of other kinds aren't listed, so a date filter can't be linked to a text filter.
- A new filter of any kind starts linked to nothing. The owner checks the Chart Filters it should change, or uses **Link all**.
- A Chart Filter links to at most one dashboard filter. One that's already linked elsewhere shows where, and checking it here moves it.
- **Starts as** is the value the dashboard opens with. By default it's **Each chart's own**, which changes nothing, so each chart runs as its SQL says until someone chooses a value. It can also be a value, such as "Last 30 days".
- The name defaults to the first linked Chart Filter's name, or "Date", "Text", "Number", or "True/false".
- Filters can be moved left and right in the bar, and removed.
- These are changes to the dashboard, and Save saves them.

A chart filter that's linked shows that it is, in the chart's box in edit mode: "Linked to Order date".

### Viewing

The dashboard shows its filters in a bar above the grid, with the same pickers as the Query page. For text filters, the picker offers the values of every linked column.

- Changing a value runs every linked chart again with it, and only those. Other charts keep their results.
- Changed values aren't changes to the dashboard. They don't enable Save, and are kept in the page's address, so a link opens the dashboard with the same values.
- ✕ puts back the value the dashboard starts as.

### When things change

- Removing a chart, or a Chart Filter in the chart editor, removes its links.
- A dashboard filter left with no links stays in the bar, marked "Not linked to any chart", so the owner sees it. It changes nothing.
- The server checks on every save that each link names a chart on the dashboard and one of its filters, of the filter's kind, and refuses the save otherwise.

## Design

### Finding and applying

`internal/filters` grows. `Target` gets a `Kind`, and its written value becomes one of four shapes, one for each kind. `Find` reads the new conditions with the same rules for where they may be. `Apply` takes a value of any kind and refuses one whose kind doesn't match the target. Column types come from the synced schema as now, with the type names Postgres uses.

### Glint database

```sql
-- 00010_dashboard_filters.sql
ALTER TABLE dashboard_charts ADD COLUMN filters jsonb NOT NULL DEFAULT '[]';
ALTER TABLE dashboards ADD COLUMN filters jsonb NOT NULL DEFAULT '[]';
```

- Chart Filters, on charts and dashboard charts, get a `kind`. A filter saved before this change has none, and is a date filter, as 005 planned.
- A dashboard's `filters` hold each filter's id, name, kind, links (`chart_id`, `filter_id`), and starting value, if it has one. A starting value is a value someone chose, not data from the customer's database.

### API (ConnectRPC)

```proto
enum FilterKind {
  FILTER_KIND_UNSPECIFIED = 0; // a date filter, in charts saved before kinds
  FILTER_KIND_DATE = 1;
  FILTER_KIND_TEXT = 2;
  FILTER_KIND_NUMBER = 3;
  FILTER_KIND_BOOLEAN = 4;
}

message FilterTarget {
  // … as now, and:
  FilterKind kind = 8;
  TextValues written_text = 9;      // what the SQL says, for each kind;
  NumberRange written_number = 10;  // `written` stays for dates
  BoolValue written_boolean = 11;
}

message FilterValue {
  repeated string targets = 1;
  oneof value {
    TimeRange time = 2;
    TextValues text = 3;
    NumberRange number = 4;
    BoolValue boolean = 5;
    AnyValue any = 6;
  }
  string name = 7; // the filter's, so a message about its value can name it
}

message ChartFilter { /* … as now, and: */ FilterKind kind = 4; }
message DashboardChart { /* … as now, and: */ repeated ChartFilter filters = 8; }

message DashboardFilter {
  string id = 1;
  string name = 2;
  FilterKind kind = 3;
  repeated FilterLink links = 4; // chart_id, filter_id
  optional FilterValue starts_as = 5;
}
```

- `Dashboard` and `DashboardInput` get `repeated DashboardFilter filters`.
- `RunDashboardChartRequest` gets `repeated DashboardFilterValue filters` (`filter_id`, value). The server reads the chart's SQL, its Chart Filters, and the dashboard's links itself, and applies each value to the Chart Filters linked to it. A value for a dashboard filter that doesn't exist is refused. The browser never sends SQL or targets for a dashboard chart.
- `FilterService.ListFilterValues(connection_id, sql, target)` returns a text target's values, as above.

### Where the work happens

- The website never parses SQL. It asks the server, as in 005.
- Values are applied on the server, so alerts and scheduled reports can use dashboard filters later.
- Rewritten SQL, filter values, and the values listed for a picker aren't logged or stored.

## Acceptance Criteria

- [x] The server finds text, number, and true/false conditions in every place 005 does, and offers none inside `OR`, `CASE`, or with a non-literal value.
- [x] Each target's kind comes from the column's type when it's known, and from the literal otherwise. The examples above are covered by tests.
- [x] Written values are put into words, as in the table above.
- [x] Each kind of value changes only its target's conditions, always as parameters. A test shows a text value containing SQL is treated only as a value.
- [x] Text values work on `text`, `varchar`, `uuid`, and enum columns, and number values on integer and numeric columns, against a real Postgres.
- [x] A value that doesn't fit the column fails the run with a message naming the filter.
- [x] The Query page shows a picker for each kind, and a text picker offers the column's values, read through `source.Query` and never stored.
- [x] A Chart Filter only holds targets of one kind.
- [x] Charts copied into a dashboard keep their filters, and the dashboard's chart editor can change them.
- [x] In edit mode, a dashboard filter of each kind can be added, named, linked to Chart Filters of its kind only, given a starting value, moved, and removed.
- [x] A new dashboard filter of any kind starts linked to nothing.
- [x] Changing a dashboard filter's value runs only its linked charts again, doesn't enable Save, and is kept in the address.
- [x] Removing a chart or a Chart Filter removes its links, and the server refuses a save with a link that doesn't fit.
- [x] Charts and dashboards saved before this change open and save unchanged, with their filters as date filters.

Finding and rewriting are covered by fixture tests, as in 005. Integration tests run rewritten SQL against a real Postgres. The pages are checked in a real browser.

### Notes from building

- A chart added while editing a dashboard gets an id the browser makes up, so a dashboard filter can link to it before it's saved. The server sees the id isn't the dashboard's, gives the chart its own, and moves the links with it.
- Postgres checks an enum's values itself, when the query runs. When it refuses a text filter's value, the message names the filter. Glint checks numbers, IDs, and true/false before the query runs.
- Escape in a picker closes its list of values first, and the picker only on a second press, so what's been chosen isn't lost.
- When a chart edited in a dashboard last ran with values chosen for its filters, it runs again as written on the way back to the dashboard, so the dashboard never shows a filtered result as the chart's own.

## Build Order

1. **Finding:** text, number, and true/false conditions, kinds from the schema and the literal, written values, and the fixtures.
2. **Applying:** rewriting, parameter types, `Any`, and the integration tests.
3. **Query page:** a picker for each kind, `ListFilterValues`, kinds on the Filters panel and on saved Chart Filters.
4. **Dashboard charts keep filters:** the migration, copying filters in, and the Filters panel in the dashboard's chart editor.
5. **Dashboard filters:** storing and checking them, Add filter and linking in edit mode, the filter bar, values in the address, and `RunDashboardChart` with values.

## Decisions to Confirm

- **A new dashboard filter starts linked to nothing,** whatever its kind. The owner chooses its links, or uses Link all. (Confirmed.)
- **The column's type decides the kind when Glint knows it, and the literal otherwise.** This keeps `status = '1'` a text filter. The alternative, the literal always, would make it a number filter.
- **Text pickers read the column's values from the customer's database when they open,** limited to 500 and never stored. Alternatively, the picker could only offer the values written in the SQL, with no extra query.
- **Dashboard charts keep their Chart Filters,** which changes 006, because a dashboard filter needs something on each chart to link to.
- **A dashboard filter starts as "Each chart's own"** unless the owner sets a value, so adding a filter never changes what the charts show until someone chooses.
- **True/false filters include a bare `is_active` and `NOT is_active`,** even though 005 skips conditions under `NOT`, because there the `NOT` is the whole condition.
