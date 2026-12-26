# 002: Charts

Status: Built. Charting query results is specified in [003](003-query-builder.md).

## Goal

A user can turn the results of a SQL query into a chart: bars and lines, or a pie. One JSON object, the **chart config**, describes the chart completely. Given the same config and data, Glint always draws the same chart.

The config is the foundation for what comes later: saved charts and dashboards will store it, and AI will write it.

## Scope

1. The chart config: its format, validation, and published JSON Schema.
2. A renderer that takes a config and data and draws bars, lines, or both combined, or a pie.
3. A public playground page for trying out configs on sample data.
4. A form and a JSON editor for the config. Both cover every setting.

### Not in this pass

- Charting query results. That's in [003](003-query-builder.md).
- Saving charts, dashboards, and sharing. The config is lost when the page reloads, as the SQL is today.
- Other chart types, such as a single number or a gauge. Each type has its own `type` value, so they fit the format later.
- Charts created by AI
- Exporting images
- Grouping or summing data in the chart. That belongs in the SQL; see "Data is never changed".

## How It Fits Together

```
chart config (JSON) ──► 1. validate ──┐
                                      ├──► 2. resolve ──► 3. compile ──► 4. draw
query result ─────────────────────────┘
```

1. **Validate** checks the JSON against the config format and returns the typed config, or errors that name the exact field.
2. **Resolve** matches the config to the data: it finds the columns, converts values, and splits rows into series. Problems such as a missing column are found here.
3. **Compile** turns the resolved chart into the charting library's own options.
4. **Draw** is a React component that hands those options to the library.

Steps 1 to 3 are plain functions with no browser or React code, so they're easy to test. Only steps 3 and 4 know which library we use.

## Charting Library: Apache ECharts

| Library | Why or why not |
|---|---|
| **ECharts 6** | **Chosen.** Draws on canvas, is configured with plain objects, offers very deep visual control and many chart types for later, and is free (Apache 2.0) |
| Vega-Lite | A good JSON format of its own, but less control over interaction and finish, and slower with large line charts |
| Highcharts | Comparable, but needs a paid license for commercial use |
| Plotly | Capable, but geared to scientific charts and a much larger download |
| Recharts (used by Mantine Charts) | Draws with SVG elements, which slows down with thousands of points, and gives less control |
| uPlot | Very fast, but deliberately minimal |

We measured the time to first draw on a development Mac, in a Chromium browser without animation:

| Chart | ECharts | Vega-Lite |
|---|---|---|
| Line, 10 series of 1,000 points | 4 ms | 14 ms |
| Line, 1 series of 100,000 points | 22 ms | 88 ms |
| Stacked bar, 5 series of 100 bars | 3 ms | 3 ms |
| Stacked bar, 10 series of 1,000 bars | 37 ms | 18 ms |

A query returns at most 10,000 rows, so both are fast enough, and ECharts has room to spare. Its advantage is control. With only the parts we need, it adds about 220 KB compressed, loaded the first time a chart is shown.

## The Chart Config

An example with stacked bars for revenue and lines for orders, both split by region:

```json
{
  "version": 1,
  "type": "series",
  "title": { "text": "Revenue and orders" },
  "x": { "column": "month", "format": { "type": "date", "pattern": "MMM YYYY" } },
  "y": [
    { "id": "money", "label": "Revenue", "format": { "type": "currency", "currency": "USD" } },
    { "id": "count", "label": "Orders", "position": "right" }
  ],
  "series": [
    { "type": "bar", "column": "revenue", "axis": "money", "splitBy": { "column": "region" }, "stack": "region" },
    { "type": "line", "column": "orders", "axis": "count", "splitBy": { "column": "region" }, "line": { "curve": "smooth" } }
  ]
}
```

The smallest valid config has only `version`, `type`, `x.column`, and one series with `type` and `column`. Everything else has a default.

### Format

`type` says what kind of chart it is, and decides which other fields apply. A config with the wrong fields for its type is an error.

```ts
type ChartConfig = SeriesChart | PieChart;

interface Common {
  version: 1;
  title?: { text: string; subtitle?: string; align?: 'left' | 'center' | 'right' };
  legend?: { show?: boolean; position?: 'top' | 'bottom' | 'left' | 'right' };
}

/** Bars, lines, or both, along an X axis. */
interface SeriesChart extends Common {
  type: 'series';
  x: {
    column: string;
    type?: 'auto' | 'category' | 'time' | 'number'; // auto: from the column's type
    label?: string;
    sort?: 'none' | 'ascending' | 'descending';     // default: query order for categories, else ascending
    format?: Format;
    tickAngle?: number;
  };
  y?: YAxis[];                                      // default: one axis on the left
  series: Series[];                                 // at least one
  orientation?: 'vertical' | 'horizontal';          // horizontal bars run left to right
  tooltip?: { show?: boolean; shared?: boolean };   // shared: every series at that X
  zoom?: boolean;                                   // drag and scroll along X
  colors?: string[];                                // replaces the default palette
  referenceLines?: { axis?: string; value: number; label?: string; color?: string }[];
}

/** Shares of a whole: one slice for each row. */
interface PieChart extends Common {
  type: 'pie';
  slices: { column: string; names?: Record<string, string>; colors?: Record<string, string> };
  value: { column: string; format?: Format };       // not a date format
  sort?: 'none' | 'ascending' | 'descending';       // default: query order, clockwise from the top
  donut?: boolean;
  labels?: { show?: boolean; content?: 'name' | 'value' | 'percent' | 'name-value' | 'name-percent' };
  tooltip?: { show?: boolean };
  colors?: string[];
}

interface YAxis {
  id: string;
  label?: string;
  position?: 'left' | 'right';
  scale?: 'linear' | 'log';
  min?: number;                                     // default: zero, or lower for negative values
  max?: number;
  format?: Format;
  gridLines?: boolean;
}

interface Series {
  type: 'bar' | 'line';
  column: string;                                   // the Y values
  name?: string;                                    // default: the column's name
  axis?: string;                                    // a Y axis ID; default: the first
  splitBy?: {                                       // one series for each distinct value
    column: string;
    names?: Record<string, string>;
    colors?: Record<string, string>;
  };
  color?: string;
  stack?: string;                                   // series with the same value are stacked
  missing?: 'gap' | 'connect' | 'zero';             // how to draw nulls; default: gap
  labels?: { show?: boolean; format?: Format };
  bar?: { width?: number; radius?: number };
  line?: {
    curve?: 'straight' | 'smooth' | 'step';
    width?: number;
    style?: 'solid' | 'dashed' | 'dotted';
    points?: boolean;
    area?: boolean;                                 // fill below the line
  };
}

type Format =
  | { type: 'number'; decimals?: number; compact?: boolean; prefix?: string; suffix?: string }
  | { type: 'currency'; currency: string; decimals?: number; compact?: boolean }
  | { type: 'percent'; decimals?: number }          // 0.25 is shown as 25%
  | { type: 'date'; pattern: string };              // Day.js patterns, such as "MMM YYYY"
```

### Multiple series

Both common shapes of query result work without rewriting the SQL:

| The result has | Use |
|---|---|
| One column per measure: `month, revenue, cost` | Two entries in `series` |
| One row per group: `month, region, revenue` | One entry in `series`, with `splitBy` on `region` |

A chart has at most 50 series after splitting. Beyond that, Glint explains the problem instead of drawing an unreadable chart.

### Rules

- The format is defined once, with Zod, in the website code. The TypeScript types and a published JSON Schema (`schemas/chart-config.v1.json`) come from it. The editor uses the schema for autocomplete, and the backend and AI can use it later.
- Unknown fields are errors, so a typo never fails silently.
- `version` lets us change the format later and upgrade old configs.
- A config never contains data or SQL, only column names.
- There is no way to pass raw ECharts options through. Anything worth configuring gets its own field, so configs stay safe, validated, and independent of the library.

## Data

The renderer takes the shape that queries already return, so nothing needs converting:

```ts
interface ChartData {
  columns: { name: string; type: string }[]; // type: the Postgres type, such as "int8"
  rows: (string | null)[][];                 // values as Postgres prints them
}
```

- With `x.type: auto`, dates and timestamps use a time axis in charts with only lines. Everything else uses categories: bars, so that each has its own label, and numbers, because a number on X is often a year or an ID.
- Positions on the chart use ordinary JavaScript numbers. Tooltips format the original text, so large numbers keep every digit.
- A tooltip writes a series' values in the series' own format, whether or not its labels are shown, or else as its axis does. It never shortens them.
- Times are shown in the time zone Postgres returned. Glint never shifts them to the browser's time zone.

### Data is never changed

A wrong chart is worse than no chart, so Glint never sums, drops, or fills in rows silently.

| Problem | What happens |
|---|---|
| A column in the config isn't in the result | Error that names the column and lists those available |
| Two columns in the result have the same name, and the config uses it | Error that suggests an alias in the SQL |
| A Y column contains text that isn't a number | Error that shows the first bad value |
| A series has several rows for one category | Error that suggests `GROUP BY` or `splitBy` |
| A series has several rows for one time or number | Drawn, with a warning |
| A log axis contains zero or negative values | Error |
| The query result was cut off at a limit | Drawn, with a warning that the chart is incomplete |
| A pie has several rows for one slice | Error that suggests `GROUP BY` |
| A pie has a negative value | Error that suggests a bar chart |
| A pie has rows without a value | Drawn without them, with a warning |
| A pie has more than 50 slices | Error that suggests grouping the rest in the SQL |

## Look

- Charts follow Glint's light or dark mode, unless the config sets colors.
- The default palette is Glint's, or the organization's own if an admin has set one: see [012](012-chart-colors.md).
- Y axes include zero, whether they have bars or lines, so a small change doesn't look large. Setting an axis's minimum overrides this. A log scale can't show zero, so it fits the values.
- Glint's palette stays distinguishable for people with color blindness, in both modes.
- The first 8 series or slices get their own color, or more if an admin added [chart colors](012-chart-colors.md). Any beyond that are gray, with a warning, unless the config sets colors.
- The legend appears when there's more than one series.
- Each chart has a text description for screen readers, and the data is always available as a table.

## Playground

`/playground/charts` works without signing in. It shows an example of every kind of chart at once, as [Distribution chart](20261223142214-distribution-chart.md) describes. Each example opens at its own address, such as `/playground/charts/pie`:

- **Left:** a switch between the form (see "Form") and a JSON editor with autocomplete and errors marked in place.
- **Right:** the chart, updated as you type, with the sample data in a table below.
- A menu at the top goes to another example.
- While the config is invalid, the last valid chart stays visible but faded, next to the error.

The sample data has 20 rows: 10 weeks in each of 2 quarters, with the columns `week`, `quarter`, `week_of_quarter`, `revenue`, `new_customers`, `returning_customers`, and `conversion_rate`. One value is null. Each week has one row, so simple charts work, and the quarters can be compared with `splitBy`. It covers time, categories, both series shapes, percentages, and gaps.

The examples and their data are in `website/src/charts/samples/`, which the tests and the screenshots use too. The first were a simple bar, a simple line, grouped bars, stacked bars, horizontal bars, bars and a line on two axes, and a pie. The pie uses a second table of 5 sales channels, because each slice needs its own row.

Both pages run entirely in the browser. They make no API calls and can't reach any customer data, which is why they're safe to make public.

## Form

The form edits the same config as the JSON editor, so the two never disagree.

- A **Chart type** menu at the top chooses between **Bar and line** and **Pie**, and the rest of the form changes to match. Switching keeps the title, legend, and colors, and carries the columns over: X becomes the slice names and the first series becomes the values, and back.

- It covers every setting. The choices and limits come from the JSON Schema, and column menus come from the data. Y columns offer only numeric columns.
- It shows only what applies: a bar has no line settings, and the menu for a series' axis appears once there are two Y axes.
- Each problem is shown at the field that caused it.
- Choosing a default, or clearing a field, removes the setting from the config, so configs stay short.
- Changing a setting keeps the others, except those that no longer apply. Switching from bars to a line drops the bar settings, and splitting by another column drops the names and colors of the old groups.
- Colors are either **Default** or **Custom**. Custom starts with the 8 default colors, which are the organization's if it has set any, ready to change. Going back to Default removes them.
- If the JSON is broken, the form says so instead of discarding what was typed.

The form takes a config and data and knows nothing about the playground, so query results will use the same one.

## Changes to the Technical Requirements

Mantine stays the only library for general UI, with two additions:

- ECharts draws charts.
- CodeMirror, already used for SQL, is also the JSON editor.

## Acceptance Criteria

- [x] `/playground/charts` works while signed out and makes no API requests.
- [x] Every example in the playground draws correctly, in light and dark mode.
- [x] Editing the JSON updates the chart without pressing a button.
- [x] Invalid JSON, unknown fields, and wrong values each show an error that names the field.
- [x] The same chart can be made from one column per measure and from `splitBy`.
- [x] Bars and lines can share a chart, on one or two Y axes.
- [x] Every problem in "Data is never changed" behaves as described.
- [x] Nulls are drawn as gaps by default, and never as zero unless asked.
- [x] A `bigint` above 2^53 is exact in the tooltip.
- [x] Text from a config or a query result can't run a script, open a link, or load an image.
- [x] The form covers every setting, and changing one keeps the others that still apply.
- [x] A line chart of 10,000 rows draws in under 100 ms on a development Mac.
- [x] People who never open a chart don't download ECharts.

Validating, resolving, and compiling are covered by unit tests. The playground is checked in a real browser.

## Build Order

1. (Done) **Config and renderer:** format, JSON Schema, validate, resolve, compile, and the chart component.
2. (Done) **Playground:** the public page, examples, and sample data.
3. (Done) **Form:** every setting, in the playground.
