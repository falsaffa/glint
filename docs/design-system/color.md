# Color

**Status:** Trying. See it at `/playground/design`.

Glint has one color of its own, a violet, for what Glint itself does. Everything else is gray, and each other color has one meaning.

## The colors

| Color | Means | Such as |
|---|---|---|
| `glint`, a violet between Mantine's violet and grape | Glint itself | Links, the main button on a page, the chosen tab or folder, a badge for what's chosen. |
| `gray` | Ordinary | Text, lines, quiet and default buttons, icons for ordinary actions. |
| `red` | Removing, and errors | Delete, Remove, a failed query. |
| `yellow` | Warnings, and favorites | A query that ran slowly, a starred chart. |
| `green` | Success | A connection that works. |
| `blue` | Information | A note to read, such as "Use a read-only database user". |

## Why

- One color of its own makes Glint recognizable, and makes the main action on a page easy to find.
- Charts start with the same violet, unless an admin gives the organization [chart colors of its own](../specs/012-chart-colors.md), so a chart looks like Glint's from its first series, and a one-series chart, the most common kind, is in Glint's color.
- Few colors, each with one meaning, let color say something. A red button means removing, every time.

## Rules

- **Color carries meaning, never decoration.** If a color doesn't say one of the things above, use gray. The only exceptions are the home page's [backdrop](backdrop.md) and the Context page's [glow](glow.md).
- **One main action per page** is drawn in Glint's color, filled. Others are default or quiet.
- **Neutrals are Mantine's own** gray and dark. Charts draw their surfaces to match them, so changing them means changing the chart theme too.
- **A box with something to know is a [callout](callouts.md),** which takes its color from what it's for.
- **Text on a color reads.** White on Glint's filled shade is 5.6:1 in light mode and 4.7:1 in dark. Links on a dark page use a lighter shade, 3, at 5.8:1, since Mantine's shade 4 is too dark there.
- **Chart colors are the chart's.** Past the first, a chart's colors come from its own palette, below, never from these meanings: a red series doesn't mean an error. The exceptions are [positive and negative](#positive-and-negative), which a chart has to ask for.

## Charts

Eight colors, in a fixed order, starting with Glint's violet. These are the defaults: an admin can replace any of them, or add more, in Settings › Charts, and Glint warns about colors that are hard to see or tell apart. A series takes the next one; they're never cycled, and past eight, series are gray unless the config names a color.

| Slot | Hue | Light | Dark |
|---|---|---|---|
| 1 | violet, Glint's own | `#7a45e0` (`glint.6`) | `#9669ea` (`glint.4`) |
| 2 | orange | `#f47230` | `#e76624` |
| 3 | aqua | `#00b894` | `#00a888` |
| 4 | yellow | `#f2a600` | `#d28e05` |
| 5 | pink | `#ee7fac` | `#e24d8b` |
| 6 | green | `#008a17` | `#0aac23` |
| 7 | sky | `#0a9bc4` | `#1aa6d0` |
| 8 | red | `#ec4647` | `#eb6263` |

- **Checked, not eyeballed.** Each mode passes the dataviz validator: every color in one lightness band, with enough color, and each color clearly different from its neighbors, for people with color blindness too. The closest neighbors are 11.8 apart in light mode and 10.1 in dark, against a target of 8.
- **Sky, not blue,** in slot 7. Slot 7 meets slot 1 around a pie of seven slices, and blue and violet are too alike there, to anyone. Sky is clearly apart from violet, at 14.6 in light mode and 9.3 in dark.
- **A scatter chart's groups** all appear together, not only beside their neighbors. The first three colors are clearly apart from each other in both modes; more than three groups are harder to tell apart.
- **Some colors are light on a white page.** Orange, aqua, yellow, and pink are below 3:1 against white, so a chart must never rely on color alone: a legend, labels, or a tooltip names each series.

### Positive and negative

For good and bad values, such as profit and loss. A chart uses them only where its config names them.

| | Light | Dark |
|---|---|---|
| Positive | `#008a17` | `#0aac23` |
| Negative | `#ec4647` | `#eb6263` |

- They're the green and red of slots 6 and 8, and admins can change them apart from the slots.
- **Never by color alone.** In dark mode, these two are only 4.7 apart for people with green color blindness, below the target of 8. Whatever uses them also shows a number, label, or icon.
- As text, they're darkened or lightened until they reach 4.5:1 against what's behind them.

## In the code

- `website/src/design/base.ts` defines the `glint` palette, ten shades, and makes it the primary color. The charts in AI apps use it too. Filled things use shade 6 in light mode and 5 in dark.
- The `cssVariablesResolver` in `theme.ts`, passed to `MantineProvider` in `main.tsx`, sets the link color on a dark page.
- `website/src/charts/theme.ts` holds the chart palette above, for each mode. Components read it with `useChartTheme`, which gives the organization's colors where it has any.
- Use `color="glint"` only where Glint's color must be named. Leaving `color` out gives it, as the primary color.

## Still open

- **The shade.** This violet is a first pick. It could lean further toward grape, or toward indigo.
- **Charts and controls share a color.** A chart's first series and a button are the same violet. Charts sit in their own boxes, so it hasn't been confusing, but it's worth watching.
- **Neutrals.** A slightly warmer or cooler gray would give Glint more character, with the chart theme changed to match.
