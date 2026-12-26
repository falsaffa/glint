# Backdrop

**Status:** Trying. See it on the home page, and at `/playground/design`, which shows every time of day.

The home page has an abstract background: a sea of dots that rolls slowly away under the greeting, with a soft light over it. No other page has one. The Context page has a [glow](glow.md) instead.

## Why

- Home is the first thing people see, and it's mostly links. With a plain page behind it, it looked unfinished.
- Many small dots that make one shape is what Glint does with data. It suggests that without looking like a chart, so nobody tries to read it.
- Everywhere else, a chart should be the only color on the page. A backdrop there would compete with the data.

## How it looks

- **The sea.** A grid of dots in Glint's violet, seen in perspective from just above. Near dots are large and far apart; toward the horizon they're small, close, and faint. A few slow swells cross each other, so they never quite repeat. One takes about 25 seconds to pass, slow enough that it's noticed rather than watched.
- **The light.** Violet at the top left, and at the top right a color that follows the time of day, along with the greeting:

| Time of day | From | Light |
|---|---|---|
| Morning | 05:00 | Peach |
| Noon | 12:00 | Sky blue |
| Afternoon | 14:00 | Gold, or amber on a dark page, where gold turns olive |
| Evening | 18:00 | Pink |
| Night | 22:00 | Indigo |

## Rules

- **Only on the home page.** This and the Context page's [glow](glow.md) are the only exceptions to [color](color.md)'s rule that color is never decoration.
- **Text comes first.** The horizon is below the greeting and its saying, and the sea fades out before the lists. Only the main button, which has a solid surface, sits on it.
- **It says nothing.** It's hidden from screen readers, and nothing depends on seeing it.
- **It moves slowly, or not at all.** For anyone who asks their computer for less motion, it keeps still.
- **It rests when it isn't seen,** scrolled away or in a hidden tab, so it doesn't use the battery for nothing.
- **It's drawn, not downloaded,** so there's no image or video to load, and it follows light and dark mode.

## In the code

- `website/src/features/home/waves.ts` draws the sea at one moment, on a canvas. Its swells, spacing, and dot sizes are there.
- `website/src/features/home/Backdrop.tsx` keeps it moving, at 30 frames a second. A frame takes about 1ms to draw.
- `website/src/design/home.css` has its colors, as `--glint-backdrop-…` tokens, and where it fades out.
- `website/src/features/home/greetings.ts` decides the time of day.

## Still open

- **Who chooses it.** An organization might want its own colors here, as it can have for charts.
- **Pausing it.** Someone who finds it distracting can only turn motion off for their whole computer.
