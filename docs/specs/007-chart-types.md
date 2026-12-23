# 007: Chart Types

Status: Built

## Goal

A chart can be a **scatter plot**, a **funnel**, a **matrix**, or a **table**, as well as bars and lines or a pie. Choosing the type is a visual choice: the editor shows the current type as a card, and clicking it opens a window of large cards, one for each type, each with a picture and a short description.

## Scope

1. **The type picker:** the card at the top of the form, and the window it opens.
2. **Scatter plot:** one point for each row, placed by two numbers, optionally sized and colored by other columns.
3. **Funnel:** stages in order, each as wide as its value, with how many carried on from the step before.
4. **Table:** the query's result as a table, with columns chosen, renamed, ordered, and formatted, and colors set by rules on the values.
5. **Matrix:** a pivot table. One column's values become the rows, another's become the columns, and each cell shows a value, shaded by its size.

Every type works everywhere charts do: the Query page, saved charts, dashboards, and the playground, in light and dark mode, and in the form and the JSON.

### Not in this pass

- Trend lines and other fitted values on scatter plots
- A total row on tables
- Editing values in a table
- Exporting a table to a file
- Clicking a value in one chart to filter another

## Words

- **Chart type:** what the config's `type` says: `series` (shown as **Bar and line**), `pie`, `scatter`, `funnel`, `matrix`, or `table`. `treemap`, `distribution`, and `ab-test` came later: see [Treemap](20261223080301-treemap.md), [Distribution chart](20261223142214-distribution-chart.md), and [A/B test chart](20261223153826-ab-test-chart.md).
- **Color rule:** a test on a table's values, such as "Status is Overdue" or "Margin is below 0", and the colors a cell or row gets when it passes.
- **Summary:** how a matrix combines several rows that fall in one cell: sum, average, count, minimum, or maximum.

## The Type Picker

- The form's **Chart type** menu becomes a card: the type's picture, its name, and its description, with a **Change** label. Clicking it, or pressing Enter or Space on it, opens the picker.
- The picker is a window titled **Choose a chart type**, with a large card for each type in a grid: three across, and fewer on a narrow screen.
- Each card has:
  - a picture of the type, drawn in the chart colors of the current light or dark mode;
  - the type's name;
  - one line saying what it's for.
- The current type's card is marked as chosen. Choosing a card switches the chart and closes the window. Escape or the close button leaves the chart as it was.
- The cards are a group of radio buttons to screen readers and the keyboard, so the arrow keys move between them.

| Type | Description |
|---|---|
| Bar and line | Compare values across categories or over time. |
| Pie | Show how parts make up a whole. |
| Treemap | Compare many parts of a whole, by size. |
| Scatter | See how two numbers relate, one point per row. |
| Funnel | Follow how many make it through each step. |
| Matrix | Cross two columns, with a value where they meet. |
| Table | The results as a table, with formats and colors. |

### Switching type

Switching keeps the title and the colors, and carries the columns over where they fit. What doesn't fit is dropped.

| To | Takes |
|---|---|
| Bar and line | The first text or date column for X, and the first number column for the series |
| Pie | The first text column for the names, and the first number column for the values |
| Treemap | The first text column for the tiles, and the first number column for the size |
| Scatter | The first two number columns for X and Y |
| Funnel | The first text column for the stages, and the first number column for the values |
| Matrix | The first two text columns for rows and columns, and the first number column for the values |
| Table | Every column, as returned |

Where the chart already used a column for the same job, that column is kept. For example, a pie's names become a funnel's stages.

Browse shows a small icon for each type, as it does now for bar and line and pie charts.

## Scatter Plot

- **X** and **Y:** columns of numbers, or dates or times for X. Each has a label, a format, a minimum and maximum, and a linear or log scale, like the Y axes of a bar and line chart.
- **Size**, optional: a column of numbers. A point's area is proportional to its value, from 4 to 40 pixels across. The legend says what size means.
- **Color by**, optional: a column whose values each get a color, with names and colors for particular values, as `splitBy` has.
- **Point name**, optional: a column shown first in the tooltip, such as a customer's name.
- Points are drawn slightly see-through, so piled-up points show as darker.
- The tooltip shows the point's name and every value it's drawn from, formatted.

| Problem | What happens |
|---|---|
| X or Y holds text that isn't a number | Error that shows the first bad value |
| A row has no X or no Y | Drawn without it, with a warning that says how many |
| A size is negative | Error |
| A row has no size | Drawn at the smallest size, with a warning |
| More than 8 color groups | The extra ones are gray, with a warning, as for series |
| A log axis has zero or negative values | Error |

## Funnel

- **Stages:** a column that names each stage. One row is one stage, in the query's order, which is usually the order of the steps. The stages can also be sorted by value instead.
- **Value:** a column of numbers, with a format.
- **Labels:** on each stage, its name and value, plus the percentage of the first stage, the percentage of the stage before, or neither.
- Every stage has the first chart color by default, because the stages are steps of one thing, not different things. Particular stages can have their own colors.
- Stages are as wide as their value, so a step with more than the one before is wider. Glint never reorders or caps stages to make the shape look like a funnel.
- Each stage is drawn as a centered bar of its own width, with its name beside it, not as a tapered trapezoid: a trapezoid narrows to the next stage's width, so the last stage would look like zero.

| Problem | What happens |
|---|---|
| Two rows for one stage | Error that suggests `GROUP BY` |
| A value is negative | Error |
| A row has no value | Drawn as an empty stage, with a warning |
| More than 50 stages | Error that suggests fewer steps in the SQL |

## Table

A table shows the query's rows as they are. It's drawn as a real table (Mantine's `Table`), not a picture, so text can be selected and screen readers read it cell by cell.

### Columns

- Every column in the result appears, in the result's order, unless the config lists columns. Then only those appear, in that order. The form lists every column, with a switch to show or hide it and buttons to move it up or down.
- Each column can have:
  - a heading, in place of the column's name;
  - a format: number, currency, percent, or date, as charts have;
  - an alignment: left, center, or right. Numbers are on the right by default, and everything else on the left;
  - a width in pixels, or automatic.
- A column the config names that isn't in the result is an error that names it and lists those available.

### Color rules

- A table has a list of color rules. Each one has:
  - the column it tests;
  - a test: is, is not, contains, is empty, is not empty, equals, doesn't equal, greater than, at least, less than, at most, or between;
  - the value or values it tests against;
  - a background color, a text color, or both;
  - whether it colors only that cell or the whole row.
- Rules are tried from the top, and the first one that passes colors the cell or row. The form has buttons to move rules up and down.
- Number tests compare numbers, so "greater than 9" is true of 10. Text tests compare the text as Postgres printed it, ignoring capitals for "contains".
- A rule that sets a background but not a text color gets black or white text, whichever is easier to read on it.
- A rule on a number test for a column that isn't numbers is an error that names the rule.

### Color scales

- A number column can also be shaded on a scale: the smallest value gets the lightest step of one color, and the largest gets the darkest, with values between in proportion. Empty cells aren't shaded.
- A color rule that passes wins over the scale.
- A scale can also have two colors, for values above and below a middle: see [012](012-chart-colors.md#positive-and-negative).

### Reading the table

- Headings stay in place while the rows scroll.
- Clicking a heading sorts by that column, and clicking again reverses it. This only changes the view, not the chart. The config can set the starting sort.
- Long tables show 50 rows to a page, with page buttons below. The config can choose 25, 50, 100, or every row on one page.
- Empty values show as a dimmed "null", as in results now.
- On a dashboard, the table fills its box and scrolls inside it.

## Matrix

A matrix is a pivot table: the values of one column become the rows, the values of another become the columns, and each cell shows a value from the rows where they meet. Like a table, it's drawn as a real table, with text, not a picture.

- **Rows** and **Columns:** a column each. Their values become the headings, in the query's order, or sorted by name or by total.
- **Value:** a column of numbers, with a format.
- **Summary:** how to combine several rows that fall in one cell. It starts as **None**, which expects at most one row per cell. Choosing **Sum**, **Average**, **Count**, **Minimum**, or **Maximum** combines them, and the value's heading says so, such as "Sum of revenue".
- **Shading:** cells are shaded on a scale of one color, light for small values and dark for large ones, so patterns stand out. It can be turned off, or have two colors around a middle, as [012](012-chart-colors.md#positive-and-negative) says. Empty cells aren't shaded and show as blank.
- **Totals**, optional: a last row and column that combine each row and column with the same summary, labeled with it, such as "Sum". With **None**, totals can't be turned on, because there would be nothing to say how to combine them.
- On a dashboard, the matrix fills its box and scrolls inside it, with its headings in place.

| Problem | What happens |
|---|---|
| Two rows for one cell, and the summary is None | Error that suggests `GROUP BY` in the SQL or choosing a summary |
| The value holds text that isn't a number | Error that shows the first bad value |
| A row has no row or column value | Shown under a "null" heading, like any other value |
| More than 200 rows or 50 columns | Error that suggests fewer values in the SQL, or swapping rows and columns |

A matrix never adds up values on its own. Every combined number comes from a summary the chart's owner chose, and says which.

## Design

### Config

The six types are one discriminated union in `website/src/charts/config.ts`, as now. Adding types doesn't change what a version 1 config means, so the version stays 1, as the rules in 004 allow. `make generate` updates the JSON Schema, and the form test makes sure every new setting has a field. The server only checks a config's outline, so it needs no change.

An older Glint that opens a chart of a newer type says it can't read it, and it can't save over it, because the form refuses an invalid config.

### Drawing

- Scatter plots and funnels go through the same steps as today: validate, resolve, and compile to ECharts, which only `compile.ts` and `EChart.tsx` know about.
- Tables and matrices are resolved the same way, with the same checks, but drawn by a React component with Mantine's `Table`, not ECharts. `Chart` chooses which to use.
- Every value is a text node. Colors come only from the config, after it's checked, or from the theme.
- The matrix's summaries are worked out in `resolve.ts`, with tests, and only when the config asks.

### Pictures

The pictures on the type cards are small drawings in `components/`, like Glint's other icons, colored from the chart theme, so they follow light and dark mode.

## Acceptance Criteria

- [x] The form's type card opens the picker, which shows the six types with pictures and descriptions, marks the current one, and switches the chart when one is chosen.
- [x] The picker works with the keyboard and a screen reader, and its pictures follow light and dark mode.
- [x] Switching type keeps the title and colors, and carries the columns over as described.
- [ ] Every new type draws correctly on the Query page, saved charts, dashboards, and the playground, in light and dark mode.
- [x] Every problem in the tables above behaves as described.
- [x] A table shows the right columns, headings, formats, and alignment, sorts by a heading, and pages long results.
- [x] Color rules apply from the top, can color a cell or a row, and choose readable text on a background.
- [x] A matrix with no summary refuses two rows in one cell, and with one, combines them and says how.
- [x] Matrix totals use the chosen summary and can't be turned on without one.
- [x] The form covers every new setting, and the JSON and the form agree.
- [x] Text from a config or a query result can't run a script, open a link, or load an image, in any type.
- [x] Browse shows an icon for each type.
- [x] Charts saved before this change open and save unchanged.

Resolving and compiling each type, the color rules, and the summaries are covered by unit tests. The pages are checked in a real browser.

## Build Order

1. **Type picker:** the card, the window, the pictures, and switching, for the two types there are now.
2. **Scatter plot:** config, resolve, compile, form, playground example, and its card.
3. **Funnel:** the same.
4. **Table:** config, resolve, the table component, columns, color rules, scales, sorting, paging, form, playground example, and its card.
5. **Matrix:** config, summaries, totals, shading, form, playground example, and its card. It shares the table component's parts.

## Decisions to Confirm

- **A matrix doesn't combine rows unless the owner chooses how.** By default, two rows in one cell is an error, as two rows for one bar is today. Choosing a summary combines them, and the headings say how. Alternatively, it could sum by default, which is what most pivot tables do, but Glint's rule is never to sum silently.
- **Tables and matrices are real tables, not pictures.** Text can be selected and read by screen readers, and they scroll in a dashboard box. They look like Glint's other tables, not like a chart.
- **Color rules: the first one that passes wins.** Alternatively, every rule that passes could apply, with later ones on top, which is harder to predict.
- **A funnel is one color by default,** because its stages are steps of one thing. Particular stages can still have their own colors.
- **Viewers can sort a table by its headings.** This doesn't change the saved chart.
- **Scatter plots have no trend lines in this pass,** because a fitted line is a number Glint works out, and deserves its own design.
