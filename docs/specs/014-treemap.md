# 014: Treemap

Status: Built

## Goal

A chart can be a **treemap**: a rectangle filled with tiles, each as large as its value. It shows how parts make up a whole when there are too many for a pie, such as revenue by product, and can group the tiles, such as products by category.

## Requirements

- **Tiles:** a column that names them. One row is one tile.
- **Size:** a column of numbers, with a format. A tile's area is proportional to its value.
- **Group by**, optional: a column that puts tiles with the same value side by side, in one color. Two groups can each have a tile with the same name.
- **Color:** with groups, each group takes the next chart color, and particular groups can have their own names and colors. Without groups, every tile has one color, the first chart color unless set, because the labels and gaps already tell tiles apart.
- **Labels:** each tile shows its name, and its value, its percentage of the whole, or neither. They're black or white, whichever is easier to read on the tile. A long name is shortened with an ellipsis. A value is shown whole or not at all, since part of a number looks like another number. Very small tiles have no label.
- **Legend:** names the groups. There's none without groups. Clicking it doesn't hide a group, because the percentages would no longer match what's shown.
- **Tooltip:** the tile's full name, its group, its value, and its percentage of the whole.
- The largest groups and tiles come first, from the top left. There's no sort setting, because the layout depends on this order.

It works everywhere charts do, as [007](007-chart-types.md) says. In the type picker it comes after Pie, described as "Compare many parts of a whole, by size." Switching to it keeps a pie's names or a funnel's stages as the tiles. Otherwise it takes the first text column for the tiles and the first number column for the size.

| Problem | What happens |
|---|---|
| Two rows for one tile in the same group | Error that suggests `GROUP BY` |
| The size holds text that isn't a number | Error that shows the first bad value |
| A size is negative | Error that suggests a bar chart |
| A size is zero or missing | Not shown, with a warning that says how many |
| Every size is zero or missing | Error |
| A tile has less than 0.01% of the whole | Drawn, with a warning that it may be too small to see |
| A row has no name or no group | Shown as "null", like any other value |
| More than 200 tiles or 50 groups | Error that suggests combining the smallest in the SQL |
| More groups than chart colors | The extra ones are gray, with a warning, as for series |

### Not in this pass

- More than one level of groups
- Clicking a group to zoom into it
- Coloring tiles by a second number, such as growth

## Config

This adds a type, so the version stays 1 and saved charts stay valid.

```ts
{
  version: 1,
  type: 'treemap',
  title?, legend?, tooltip?,        // as for a pie
  tiles: { column: string, names?: Record<string, string> },
  value: { column: string, format?: ValueFormat },
  groupBy?: {
    column: string,
    names?: Record<string, string>,
    colors?: Record<string, string>,
  },
  labels?: {
    show?: boolean,                         // the default is true
    content?: 'name' | 'name-value' | 'name-percent',  // the default is name-value
  },
  color?: string,                   // only without groupBy, as legend and colors are only with it
  colors?: string[],                // only with groupBy
}
```

## Design

- It goes through the same steps as a pie: validate, resolve, and compile to ECharts. The server needs no change beyond the schema that `make generate` updates.
- Glint lays out the tiles itself, in `squarify.ts`, and draws them with ECharts' `custom` series, one for each group. ECharts' own `treemap` was tried first. It leaves out tiny tiles, has no legend for groups, and cuts a number that doesn't fit without showing that it did, so "385" could read as "38".
- Groups are named in the legend, not in a strip above their tiles. A strip takes space from the tiles, so their areas would no longer be proportional across groups.

## Acceptance Criteria

- [ ] A treemap draws correctly, with and without groups, on the Query page, saved charts, dashboards, and the playground, in light and dark mode.
- [x] Every problem in the table above behaves as described.
- [x] Labels are readable on every chart color, and never spill out of their tile.
- [x] Colors follow the organization's, and `"positive"` and `"negative"` work.
- [x] The picker, its picture, and Browse's icon include the treemap, and switching carries the columns over.
- [x] The form covers every setting, and the JSON and the form agree.
- [x] Text from a config or a query result only ever goes onto the canvas or into text nodes.

Resolving, compiling, and switching are covered by unit tests. The rest is checked in a real browser.

## Build Order

One branch: config, resolve, compile, tooltip, form, picker card and icon, and playground examples with and without groups. It also adds the type to the lists in 007.

## Decisions

All confirmed.

- **One level of groups.** This covers most uses, and keeps the form simple. More levels would need zooming to be readable.
- **One color without groups.** Alternatively, each tile could have its own color, as in a pie, but most treemaps have more tiles than there are colors.
- **At most 200 tiles.** Beyond that, most are too small to label or point at.
