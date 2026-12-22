# Navigation

**Status:** Trying. See it across the top of every page once signed in.

The header has three parts, each with its own job: Glint's name on the left, the pages in the middle, and the user's own things on the right, set apart from the pages.

## The three parts

| Part | Holds | Looks |
|---|---|---|
| Left | Glint's mark and name, which go home. When a chart or dashboard is open, where you are, at the end nearest the pages. | The mark, a four-pointed star on Glint's color, beside the name in semibold. Where you are is a pill filled with Glint's light color, with the chart's or dashboard's icon and name. |
| Middle | Where you can go: Bookmarks, Browse, and Settings for admins. | A rounded track, centered on the page. The page you're on sits in it as a solid chip, as the chosen segment of a segmented control does. The others are muted text, and darken on hover. The whole track lifts on hover. |
| Right | What's yours or what you start: New, then your avatar and its menu. | New is a pill in Glint's color, the one filled button in the header. The avatar is last, at the far edge. |

## Why

- Each part answers one question: where am I (left), where can I go (middle), and what can I do or change about me (right). Grouping them makes each easy to find without reading the others.
- A track with one chosen chip shows every page and the one you're on at a glance, the way a segmented control does, which the app already uses elsewhere, such as Form and JSON in the chart editor.
- Centered pages stay in the same place however long the name or the right side gets.

## Rules

- **Pages go in the middle; actions don't.** A link to somewhere, or a menu of places such as Bookmarks, belongs in the track. Something that makes or changes things, such as New, goes on the right.
- **One chosen page, or none.** The page you're on marks its item, and nothing else in the track looks chosen. A menu in the track that's open is tinted as if hovered.
- **An open chart or dashboard is shown on its own.** It isn't one of the pages, so no page in the track is chosen. Instead a pill to the left of the track names it, with its icon: a chart's type, or the dashboard icon. A chart not yet saved is "New chart", and a chart's name changes there as it's typed. The pill sits at the end of the left part, so the track stays centered whether it's there or not.
- **The track lifts as one.** Hovering anywhere on it, reaching it with the keyboard, or opening a menu in it lifts the whole track. Its items only gain a faint tint: they're segments of one control. See [lift](lift.md), one lift at a time.
- **Where you are doesn't lift,** since clicking it does nothing. Lifting is a promise.
- **The header is pill-shaped,** an exception to [corners](corners.md)' rule against pills: the track is a pill, so New is one too, to match.
- **No line until it's needed.** The header's bottom line shows only once the page has scrolled under it.

## In the code

- `website/src/features/shell/Header.tsx` is the header, used by `App.tsx`.
- `website/src/design/nav.css` has `glint-header`, a three-column grid; `glint-nav`, the track; and `glint-nav-item`, an item in it. An item with `aria-current="page"` is chosen. Its tokens are `--glint-nav-track`, `--glint-nav-track-edge`, `--glint-nav-chosen`, and `--glint-shadow-segment`.
- `glint-place` is the where-you-are pill. `useOpenItem` in `Header.tsx` finds the open chart or dashboard, from the editor's and the dashboard's state.
- A new page in the header is one more entry in `pages` in `Header.tsx`. A menu in the track, as `BookmarksMenu` is, uses an `UnstyledButton` with the class `glint-nav-item`.

## Still open

- **Narrow windows.** On a phone, three parts don't fit in one row. The pages could move into a menu there.
- **More pages.** The track suits a handful of pages. If Glint grows past five or six, they'd need grouping.
- **Where you are, clickable.** The pill could open the folder the chart or dashboard is in, or a menu of what's beside it.
- **The mark.** The star is a placeholder until Glint has a real logo.
