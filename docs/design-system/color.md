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
- Violet is far from the blue that starts the chart palette in `website/src/charts/theme.ts`. Charts are the content: if the controls were the same blue as the first series, data would look like something to click, and controls like data.
- Few colors, each with one meaning, let color say something. A red button means removing, every time.

## Rules

- **Color carries meaning, never decoration.** If a color doesn't say one of the things above, use gray.
- **One main action per page** is drawn in Glint's color, filled. Others are default or quiet.
- **Neutrals are Mantine's own** gray and dark. Charts draw their surfaces to match them, so changing them means changing the chart theme too.
- **Text on a color reads.** White on Glint's filled shade is 5.6:1 in light mode and 4.7:1 in dark. Links on a dark page use a lighter shade, 3, at 5.8:1, since Mantine's shade 4 is too dark there.
- **Chart colors are the chart's.** A chart's palette is set by its config and the chart theme, never by these meanings.

## In the code

- `website/src/design/theme.ts` defines the `glint` palette, ten shades, and makes it the primary color. Filled things use shade 6 in light mode and 5 in dark.
- Its `cssVariablesResolver`, passed to `MantineProvider` in `main.tsx`, sets the link color on a dark page.
- Use `color="glint"` only where Glint's color must be named. Leaving `color` out gives it, as the primary color.

## Still open

- **The shade.** This violet is a first pick. It could lean further toward grape, or toward indigo.
- **Information.** Notes use Mantine's blue, which is close to the chart blue. They could use gray, or Glint's color, instead.
- **Neutrals.** A slightly warmer or cooler gray would give Glint more character, with the chart theme changed to match.
