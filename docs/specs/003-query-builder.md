# 003: Query Builder

Status: Built

## Goal

On one page, a user writes SQL, sees the results as a table, and turns them into a chart. The page always fills the window, so the SQL and its results are visible together.

This replaces the layout of the Query page from [001](001-postgres-connection.md), and adds the chart form from [002](002-charts.md) to it.

## Scope

1. A new layout for the Query page: the SQL on top, the results below, each scrolling on its own.
2. A database selector above the SQL.
3. A switch between viewing results as a table or a chart.
4. The chart builder: the existing form beside the SQL and the chart.
5. Collapsing the SQL to make room for the results.

The server and API don't change.

### Not in this pass

- The schema browser. It's hidden for now and comes back later. Until then, schemas are refreshed on the Connections page, and the SQL editor still suggests tables and columns.
- Saving queries or charts. As today, reloading the page clears them.
- Several queries open at once, and query history
- Building a query without SQL. "Query builder" means this page, not a visual editor for SQL.
- Queries written by AI

## Layout

```
┌──────────────────────────────────────────────────────────────┐
│ Glint   Query  Connections  Status                      User │
├──────────────────────────────────────────────────────────────┤
│ Database: [Shop ▾]                                           │
├────────────────────┬─────────────────────────────────────────┤
│ Chart type         │ SELECT month, region, sum(total)        │
│ X axis             │ FROM orders                             │
│ Series             │ GROUP BY 1, 2                           │
│ Y axis             ├─────────────────────────────────────────┤
│ Title              │ [⌃] [Run]  24 rows      [Table | Visualize] │
│ Colors             ├─────────────────────────────────────────┤
│ ...                │                                         │
│                    │                  chart                  │
│                    │                                         │
└────────────────────┴─────────────────────────────────────────┘
       1/3                              2/3
```

The chart editor stays in both views, so switching to the table and back keeps it as it was. Dragging the line between the editor and the rest changes how wide it is, from a fifth to three fifths of the page.

With the SQL collapsed, the results toolbar moves up under the database selector, and the results get the rest of the height.

### Database selector

- Sits at the top left, above the SQL, and always shows which database the query runs on. It lists every connection by name.
- Changing it keeps the SQL and the chart settings, cancels a running query, and clears the results, so results are never shown under the wrong database's name. It doesn't run the query.

### SQL pane

- Takes the top half at first. Dragging the line between the panes changes the split.
- ⌘ or Ctrl + Enter runs the query, as well as the **Run** button below it.

### Results toolbar

The bar between the two panes is always visible. It holds:

- **Collapse icon:** slides the SQL pane up out of sight. Clicking it again slides it back at its previous size, with the SQL, cursor, and undo history intact. With reduced motion turned on, it closes without sliding.
- **Run** button, and **Cancel** while a query is running. They're here so a query can be run again while the SQL is collapsed.
- **Row count and run time.**
- **Table | Visualize:** chooses how to view the results. Table is the default. Visualize shows the chart, in a card. Switching doesn't run the query again, and running a query keeps the current choice.

### Results pane

| State | Shows |
|---|---|
| Nothing has run yet | A short hint to run a query, in both views |
| Running, with earlier results | The earlier results, faded, so the chart and form don't jump |
| Running, without earlier results | A loading indicator |
| Failed | The database's error and its position, in both views |
| Cancelled | A note that the query was cancelled |
| No rows | Table: the column names. Chart: a message that there's nothing to draw |
| Cut off at a limit | Table: the results, with a warning below them, left of the page buttons, such as “More than 10,000 rows returned”. Pointing at it says how to see the others. Chart: a warning above the chart |

## Chart Builder

- The chart editor takes the left third at first, at the full height of the page. It's the form, without the playground's **Form | JSON** switch. The JSON shows only when a config has a mistake to fix, such as a saved one that no longer fits the format. The SQL and the results share the rest, one above the other.
- The editor scrolls on its own, so the chart stays in view while editing.
- Without results, the editor's place shows a hint to run a query, so the SQL doesn't move when a query fails.
- The chart updates as the form changes. If the config has a problem, the last valid chart stays visible but faded, next to the error.
- The playground and this page use the same editor and preview components. The playground differs only in its sample data and examples.

### First chart

Opening Chart suggests a config from the results, so there's something to adjust rather than an empty form:

1. **X** is the first date or timestamp column. Without one, it's the first text column, and without that, the first numeric column.
2. **Y** is the first numeric column that isn't X, skipping columns that contain `NaN` or infinity, and columns named `id` or ending in `_id` unless there's nothing else.
3. **Type** is a line if X is a date or timestamp, and bars otherwise.
4. **Split by:** if an X value has several rows, the series is split by the first text column with 2 to 8 values that leaves one row per X value in each group.

A result with a single column of numbers, other than an ID, starts as a [distribution](20261223142214-distribution-chart.md) instead.

Columns that share a name with another are skipped. If rows still repeat after step 4, the form shows the usual error suggesting `GROUP BY` or a split. If no column can be Y, a message explains what a chart needs.

### When the results change

- If the user hasn't changed the suggested config, new results get a new suggestion.
- Once they've changed it, it's kept. If a column it uses is gone, the error appears at that field.

## Small Screens and Accessibility

- On narrow screens the chart editor sits below the chart, and the page scrolls.
- Every control works from the keyboard, including the line between the panes. The collapse icon has a label, and tells screen readers whether the SQL is shown.

## Design

- The panes use Mantine's `Splitter`, which supports dragging, collapsing, and the keyboard.
- `ChartEditor` (form and JSON) and `ChartPreview` (the chart and its problems) are in `website/src/charts/`. They take a config and data, so each page can place them where it likes.
- Suggesting a config is a plain function from results to config, also in `website/src/charts/`.
- The SQL, results, view, and chart config are kept in the Redux store. The config never leaves the browser in this pass.

## Acceptance Criteria

- [x] The page fills the window without scrolling as a whole, and starts with the SQL and results sharing the height equally.
- [x] The database selector shows the current database. Changing it keeps the SQL and chart settings, and clears the results.
- [x] Table and Chart show the same results, and switching between them sends no request or change to the chart editor.
- [x] The chart editor takes the left third at full height, in both views, with the SQL above the results on the right. Dragging changes its width.
- [x] Hiding the SQL slides it away, unless the system asks for reduced motion.
- [x] Collapsing the SQL gives its space to the results. Expanding it restores the size, SQL, cursor, and undo history.
- [x] A query can be run and cancelled while the SQL is collapsed.
- [x] Results with a date and a numeric column draw a valid chart without changing any setting.
- [x] Results with one row per date and group are split by group in the suggested chart.
- [x] Running an edited query again keeps the user's chart settings, and names any missing column at its field.
- [x] A user can chart a query result using only the form, then see and edit the same chart as JSON.
- [x] Every state in the results pane table appears as described.
- [x] The playground still works signed out, makes no API requests, and uses the same chart editor.
- [x] People who only use the Table view don't download ECharts.

Suggestions and state changes are covered by unit tests. The layout is checked in a real browser, in light and dark mode.

## Build Order

1. (Done) **Layout:** the two panes, database selector, results toolbar, collapsing, and the Table view.
2. (Done) **Chart builder:** the Table | Chart switch, the shared component, suggested config, and the Chart view.
