# Distribution chart

Status: Draft, with the decisions below

## Goal

A chart can be a **distribution**: how a set of values spreads out, where its middle is, and how much of the whole falls in each part. It answers questions such as "how much do most orders come to?" and "how many customers are over 60?"

Today that takes a bar chart and SQL that groups the values into bins, counts them, and works out the percentiles. Here, `SELECT total FROM orders` is enough. Glint does the rest.

It starts with one place to see every kind of chart on realistic data, so this chart can be judged beside the others as it's built.

## Words

- **Value:** what's being measured, such as an order's total. The **population** is all of them.
- **Bin:** a range of values that share a bar, such as $20 to $30.
- **Percentile:** the value that a given share of the population is at or below. Half is at or below the **median**, and 90% is at or below the 90th percentile.
- **Tail:** the few values far from the rest, such as three very large orders.

## Requirements

### The charts gallery

`/playground/charts` becomes the one place to see Glint's charts. It exists now, but shows one example at a time, in a menu.

- It shows every example at once, as cards under a heading for each type of chart. Each card has the chart, its name, and one line on when to use it.
- A switch at the top shows them in light, dark, or the system's mode, as the design playground has.
- Clicking a card opens that example with its form, its JSON, and its data, as the page does today. Each has its own address, such as `/playground/charts/pie`, so it can be shared.
- It stays public, and never calls the API.

Chart samples are in three places today, and this makes them one:

| Today | After |
|---|---|
| The playground's examples and data | The one set of samples, in `website/src/charts/samples/` |
| Settings › Charts, whose preview has its own sales data and configs | Uses the same set. The page looks the same |
| The design playground's cards, with small drawings of charts | Stays, since it shows cards and not charts. It gets a link to the gallery |

The screenshot tests and the chart tests use the same set, so what's in the gallery is what's tested. A test fails if a type of chart has no example.

**The data** should look like a real business. Today's examples keep theirs, which proves that moving them changes nothing. Distributions get a new set of 2,000 made-up orders from one shop, always the same ones, with a long tail and a few missing values:

| Example | Shows |
|---|---|
| Order totals | Money, a long tail, and automatic bins |
| Items per order | Whole numbers, with a bar for each |
| Profit per order | Values below zero |
| Delivery days, already counted | A value and a count |
| Order size: small, medium, large | Text values |

### What to give it

| The query returns | For example | Glint |
|---|---|---|
| One row for each thing | `SELECT total FROM orders` | Counts the rows |
| A value, and how many have it | `SELECT items, count(*) FROM orders GROUP BY 1` | Uses the counts. Rows with the same value are added together |

- Other columns in the result are ignored, so a query written for something else works too.
- **Glint suggests it.** When a result has one column of numbers and more than one row, the first chart is a distribution. Today it's a table. An ID column, such as `customer_id`, stays a table.
- Values can be numbers or text. **Text** gets a bar for each value, in the query's order or the largest first, with its share of the whole. It has no bins, median, or percentiles, because text has no middle. This also covers results that are already in bins, such as "0–10" with a count.

### Bins

By default, Glint chooses:

- **Whole numbers that span up to 30** get a bar for each, such as 1, 2, 3 items. A number nobody has keeps its empty place, so gaps show.
- **Anything else** gets about 8 to 30 bins of one round width: 1, 2, or 5, times a power of ten. They start at a multiple of it, so edges are $20 and $30, never $19.37.
- **A long tail** is gathered into one bar at the end, such as "$240 or more". Otherwise one $12,500 order would squeeze all the others into a single bar. The bar is set apart by a gap and says how many it holds, so nothing is hidden.

The chart's owner can instead choose a bar for each value, a bin width, or a number of bins, and where the first and last bins are. Values outside those go into the end bars, never away.

A value on an edge goes in the bin above it: $30.00 is in "$30 to $40". Whole numbers in bins are named by what they hold, such as "20–24".

### Median and percentiles

```
              25%   Median   75%         90%
            $30.13  $49.63  $78.78      $122.86
  14% │      ██┆▄▄   ┃        ┆           ┆
  12% │      ██┆██ ██┃▄▄      ┆           ┆
  10% │   ██ ██┆██ ██┃██      ┆           ┆
   8% │   ██ ██┆██ ██┃██ ██ ▄▄┆           ┆
   6% │   ██ ██┆██ ██┃██ ██ ██┆▄▄         ┆
   4% │   ██ ██┆██ ██┃██ ██ ██┆██ ▄▄ ▄▄   ┆
   2% │▄▄ ██ ██┆██ ██┃██ ██ ██┆██ ██ ██ ██┆██ ██ ▄▄ ▄▄ ▄▄ ▄▄ ▄▄ ▁▁ ▄▄ ▁▁ ▁▁ ▁▁   ▄▄
      └────────────────────────────────────────────────────────────────────────  ──
       $0             $50            $100           $150           $200    $240 or more
```

This sketch shows order totals from 2,000 made-up orders, as a share of all orders.

- The **median** is a solid line, with its name and value.
- The **25th, 75th, and 90th percentiles** are thinner, dashed lines, each with its value. The owner can choose others, or none. The average can be added too, and is off by default because a long tail pulls it up.
- When labels would overlap, they move to a second row. When there's still no room, such as in a small box on a dashboard, the median keeps its label and the others show theirs when pointed at.
- With a bar for each value, a line is drawn at the center of its bar, or between two bars if it falls between them.
- They're worked out from every value, before binning, so changing the bins never moves them. The method is the one that Excel's `PERCENTILE.INC` and Postgres's `percentile_cont` use, so the numbers match.

**How much of the whole is in a bar:**

- The Y axis shows each bar's **share of the whole**, or the count if the owner prefers.
- Pointing at a bar shows its range, its count, its share, and the running total. For example: "$40 to under $50. 248 orders, 12.4%. 50.3% are under $50."
- The chart's description for screen readers gives the count, the median, and the percentiles.

### More rows than Glint loads

Glint loads at most 10,000 rows. For most charts, a cut-off result is incomplete. For this one it's **wrong**, and looks fine. In a test with 100,000 orders whose prices grew over time, the first 10,000 gave a median of $37. The true median was $49.

So a distribution is never drawn from part of a result. When a result is cut off, Glint asks the database to count the values instead, by wrapping the query:

```sql
SELECT "total", count(*) FROM (
  -- the query, as written
) AS q GROUP BY 1
```

This gives the exact chart and percentiles. A million test orders took 0.06 to 0.23 seconds, and the percentiles were the same as from the rows.

- It happens by itself, and the chart says so: "Counted from 1,000,000 rows".
- Dashboards always ask this way, since they show no table of rows. They then load faster too.
- It's still one read-only statement, with the same limits and filters.
- If there are more than 10,000 different values, the chart shows an error that suggests rounding, such as `round(total)`. A million orders had 31,767 different amounts in cents, but only 732 in whole dollars.

### When something's wrong

| Problem | What happens |
|---|---|
| A value is missing | Left out, with a warning that says how many |
| A column of numbers holds `NaN` or `Infinity` | Error that shows it |
| A count is negative, missing, or not a whole number | Error that shows the first one |
| Every value is the same | One bar, and the lines meet on it |
| Fewer than 20 values | Drawn, with a warning that it's too few to say much |
| Text with more than 50 different values | Error that suggests a table, or combining the smallest in the SQL |
| Bins chosen by the owner would make more than 200 bars | Error that suggests a wider bin |
| The values are dates or times | Error that suggests a bar chart by day or month |
| The query can't be wrapped, such as `EXPLAIN`, or two columns share a name | Error that says why |

### Not in this pass

- Comparing distributions, such as order totals by region
- Dates and lengths of time as values
- A smooth curve, a running-total line, or a box plot
- Log scales

## Design

### Config

This adds a type, so the version stays 1 and saved charts stay valid.

```ts
{
  version: 1,
  type: 'distribution',
  title?, tooltip?,                 // as for a pie
  values: { column: string, label?: string, format?: ValueFormat },
  counts?: { column: string },      // without it, each row counts as one
  bins?: {                          // only for numbers
    by?: 'auto' | 'value' | 'width' | 'count',  // the default is auto
    width?: number,                 // only with width
    count?: number,                 // only with count
    from?: number, to?: number,     // the rest goes into the end bars
  },
  markers?: {                       // only for numbers
    median?: boolean,               // the default is true
    percentiles?: number[],         // the default is [25, 75, 90]
    average?: boolean,              // the default is false
  },
  measure?: 'share' | 'count',      // the default is share
  sort?: 'none' | 'descending',     // only for text
  labels?: { show?: boolean },      // each bar's share or count
  color?: string,
}
```

### Website

- It goes through the same steps as other charts: validate, resolve, and compile to ECharts. Bins, counts, and percentiles are plain functions in a new `distribution.ts`, with their own tests.
- Rows without counts become values with counts first, so there's one path to test, whichever way the data came.
- All bars are one color, the first chart color, since they're parts of one thing. The lines use the text color, so they read on the bars in both modes.
- In the type picker it comes after Scatter: "See how values spread out, and where the middle is." Switching to it takes the first number column, and keeps a scatter's X.

### Server

- `RunQuery`, `RunChart`, and `RunDashboardChart` get an optional `count_by`: the column to count. The server applies the filters first, then wraps the SQL, and quotes the column's name.
- It gives nobody more than they can see now. It only counts a result the caller may already read.
- The wrapped query goes through `source.Query`, like any other. A semicolon at the end of the SQL has to go first, because it can't be inside the parentheses. Errors still point at the right place in the SQL as the user wrote it.
- AI apps get `count_by` as part of the tools they have, and the new type from the published schema.

## Acceptance Criteria

- [ ] The gallery shows every example in light and dark, each opens at its own address, and the page never calls the API.
- [ ] Moving the samples changes no existing screenshot, and Settings › Charts looks the same.
- [ ] `SELECT total FROM orders` and Run give a distribution, with nothing else to set.
- [ ] The same data as rows, as values with counts, and counted by the database gives the same chart.
- [ ] The median and percentiles match Postgres's `percentile_cont`.
- [ ] Every value is in exactly one bar, so the counts add up to the population.
- [ ] A distribution is never drawn from a cut-off result.
- [ ] Every problem in the table above behaves as described.
- [ ] It works on the Query page, saved charts, dashboards, and the gallery, in light and dark mode, and in the form and the JSON.
- [ ] Text from a config or a query result only ever goes onto the canvas or into text nodes.
- [ ] Its main journey has an end-to-end test, on a result with more than 10,000 rows, and each example has a screenshot.

## Build Order

Each step is its own branch.

1. **The gallery:** one set of samples, the cards, and an address for each example. This changes how the playground's end-to-end and screenshot tests find an example, but not what they check.
2. **The chart:** bins, percentiles, drawing, tooltip, form, picker card, and the five examples in the gallery. A cut-off result shows an error for now. You can judge the look here, before it's anywhere else.
3. **Suggesting it** on the Query page, with its end-to-end test.
4. **Counting in the database,** for results of any size.

## Decisions to Confirm

1. **Lines at 25, 50, 75, and 90 by default.** The first three show where the middle half is, and 90 answers "what do nearly all come to?" Alternatively, only the median and 90, which is calmer.
2. **The Y axis shows shares, not counts.** You asked what part of the total fits in each category, and this says it directly. Counts are in the tooltip, and one setting away.
3. **A long tail is gathered into a last bar by default.** Without it, a few extreme values make the chart unreadable. The cost is that the last bar covers a wider range than the others, so it's set apart and labeled.
4. **Glint counts in the database when there are too many rows.** This is the first time a chart changes the query that runs. Alternatively, it could only explain how to count in the SQL, which is less work, but brings back what this chart is meant to remove.
5. **Text values get bars and shares, without a median.** Alternatively, only numbers are allowed, and text stays a bar chart with SQL.
