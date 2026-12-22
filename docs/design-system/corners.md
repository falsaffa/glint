# Corners

**Status:** Trying. See it in Browse, and at `/playground/design`.

Glint has no sharp corners. Anything that shows as a shape of its own, by a background, a border, or a shadow, has rounded corners, even if it only shows for a moment, such as a highlight under the pointer.

## Why

- Rounded corners read as objects you can pick up, which is what [lift](lift.md) says they are. A lifted shape with square corners looks cut out of the page instead.
- They're softer to look at across a page full of tables and charts, and they make one highlighted row or folder easy to tell from the lines around it.

## Rules

- **Every surface is rounded.** Buttons, inputs, cards, menus, dialogs, badges, and highlights all have a radius.
- **Highlights too.** A row or a list item highlighted on hover, or marked as chosen, such as the open folder in the folder tree, is rounded like a card, not drawn as a band from edge to edge.
- **Size sets the radius.** Small controls, such as buttons and inputs, use Mantine's default radius, `sm`. Cards, menus, dialogs, rows, and list items use `md`. Nothing is rounded into a pill unless it is one, such as a badge or an avatar, or sits in the header, whose pages are a pill-shaped track: see [navigation](navigation.md).
- **Except where a surface meets the window.** The header and other bars that run the full width or height of the window keep square corners, since they're part of the window's edge, not shapes on the page.
- **Lifting rows drop their lines.** A table whose rows lift, such as Browse's, has no lines between its rows, so a lifted row isn't cut by them. A simple table of one-line rows, which doesn't lift, keeps its lines. See [lift](lift.md).
- **Nested shapes match.** A shape inside a rounded one keeps a radius no larger than its parent's, so their edges run parallel.

## In the code

- Mantine rounds its own components. The theme in `website/src/design/theme.ts` rounds what it doesn't, such as `NavLink`.
- `--glint-radius-item`, in `website/src/design/lift.css`, is the radius of a highlighted row or list item: Mantine's `md`.
- A table row can't round its own corners, so `.glint-lift-row` rounds the outer corners of its first and last cells, and the cells carry the highlight.

## Still open

- **One radius or two.** Two radii, `sm` and `md`, are a guess. A single, larger radius everywhere would look softer but less precise.
