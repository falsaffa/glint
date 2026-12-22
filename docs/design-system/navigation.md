# Navigation

**Status:** Trying. See it across the top of every page once signed in.

The header has three parts, each with its own job: Glint's name on the left, the pages in the middle, and the user's own things on the right, set apart from the pages.

## The three parts

| Part | Holds | Looks |
|---|---|---|
| Left | Glint's mark and name, which go home. | The mark, a four-pointed star on Glint's color, beside the name in semibold. |
| Middle | Where you can go: Bookmarks, Browse, and Settings for admins. | A rounded track, centered on the page. The page you're on sits in it as a solid chip, as the chosen segment of a segmented control does. The others are muted text, and darken on hover. |
| Right | What's yours or what you start: New, then your avatar and its menu. | New is a pill in Glint's color, the one filled button in the header. The avatar is last, at the far edge. |

## Why

- Each part answers one question: where am I (left), where can I go (middle), and what can I do or change about me (right). Grouping them makes each easy to find without reading the others.
- A track with one chosen chip shows every page and the one you're on at a glance, the way a segmented control does, which the app already uses elsewhere, such as Form and JSON in the chart editor.
- Centered pages stay in the same place however long the name or the right side gets.

## Rules

- **Pages go in the middle; actions don't.** A link to somewhere, or a menu of places such as Bookmarks, belongs in the track. Something that makes or changes things, such as New, goes on the right.
- **One chosen page.** The page you're on, and the pages under it, such as a chart under Browse, mark that item. Nothing else in the track looks chosen. A menu in the track that's open is tinted as if hovered.
- **The track doesn't lift.** Items in it gain a faint tint on hover, not a lift: they're segments of one control, and the chosen chip already sits above the others. See [lift](lift.md), one lift at a time.
- **The header is pill-shaped,** an exception to [corners](corners.md)' rule against pills: the track is a pill, so New is one too, to match.
- **No line until it's needed.** The header's bottom line shows only once the page has scrolled under it.

## In the code

- `website/src/features/shell/Header.tsx` is the header, used by `App.tsx`.
- `website/src/design/nav.css` has `glint-header`, a three-column grid; `glint-nav`, the track; and `glint-nav-item`, an item in it. An item with `aria-current="page"` is chosen. Its tokens are `--glint-nav-track`, `--glint-nav-track-edge`, `--glint-nav-chosen`, and `--glint-shadow-segment`.
- A new page in the header is one more entry in `pages` in `Header.tsx`. A menu in the track, as `BookmarksMenu` is, uses an `UnstyledButton` with the class `glint-nav-item`.

## Still open

- **Narrow windows.** On a phone, three parts don't fit in one row. The pages could move into a menu there.
- **More pages.** The track suits a handful of pages. If Glint grows past five or six, they'd need grouping.
- **The mark.** The star is a placeholder until Glint has a real logo.
