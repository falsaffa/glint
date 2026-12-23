# Backdrop

**Status:** Trying. See it on the home page, and at `/playground/design`, which shows every time of day.

The home page has an abstract background: soft light behind the greeting, and a ribbon of fine lines across it. No other page has one.

## Why

- Home is the first thing people see, and it's mostly links. With a plain page behind it, it looked unfinished.
- Everywhere else, a chart should be the only color on the page. A backdrop there would compete with the data.

## How it looks

- **Two lights.** One, at the top left, is always Glint's violet. The other, at the top right, follows the time of day, along with the greeting:

| Time of day | From | Second light |
|---|---|---|
| Morning | 05:00 | Peach |
| Noon | 12:00 | Sky blue |
| Afternoon | 14:00 | Gold, or amber on a dark page, where gold turns olive |
| Evening | 18:00 | Pink |
| Night | 22:00 | Indigo |

- **A ribbon of lines,** in Glint's violet, that folds as it crosses the page. It nods to a line chart without looking like one: it has no axes, points, or labels, so nobody tries to read it.

## Rules

- **Only on the home page.** This is the one exception to [color](color.md)'s rule that color is never decoration.
- **Text comes first.** The lines are faint in the middle, where the greeting is, and everything fades into the plain page before the lists. Cards on it have a solid surface.
- **It says nothing.** It's hidden from screen readers, and nothing depends on seeing it.
- **It doesn't move.** Something moving behind text is tiring on a page people see many times a day.
- **It's drawn, not downloaded.** CSS gradients and an SVG, so there's no image to load, and it follows light and dark mode.

## In the code

- `website/src/features/home/Backdrop.tsx` draws it, and works out its lines once.
- `website/src/design/home.css` has its colors, as `--glint-backdrop-…` tokens.
- `website/src/features/home/greetings.ts` decides the time of day.

## Still open

- **Who chooses it.** An organization might want its own colors here, as it can have for charts.
- **The seasons, or the weather.** Fun, but a page that surprises people too often stops being restful.
