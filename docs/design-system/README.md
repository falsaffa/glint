# Design System

How Glint looks and feels, and why. It grows one idea at a time: each idea gets its own file, is tried in the design playground, and joins this list once it's decided. Nothing here needs settling before it's needed.

## How it works

- **One idea per file.** Each says what the idea is, why, the rules that follow from it, and what's still open.
- **Tried before decided.** `/playground/design` shows each idea on real components, in light and dark. It's public and runs in the browser alone, like `/playground/charts`, so it never calls the API.
- **Built on Mantine.** Glint uses Mantine's components and its defaults. An idea changes Mantine's look through the theme in `website/src/design/theme.ts` and the CSS beside it, never by replacing components. Only something niche that Mantine doesn't have, such as a diagram, comes from another library, styled to match: see [technical requirements](../technical-requirements.md#website).
- **Tokens, not values.** Each idea puts its values, such as shadows and timings, in CSS variables named `--glint-…`. Pages use the tokens or the classes that use them, never the raw values, so the idea can change in one place.
- **Both color schemes, and reduced motion.** An idea works in light and dark mode, and without motion for people who ask for less.

## Ideas

| Idea | Status | In short |
|---|---|---|
| [Brand](brand.md) | Trying | A star on a violet tile, with Glint's name always as text, and one loader everywhere: the star over a wave of dots. |
| [Lift](lift.md) | Trying | What you're about to use comes off the page. |
| [Corners](corners.md) | Trying | No sharp corners: every surface, even a highlight, is rounded. |
| [Icon buttons](icon-buttons.md) | Trying | Lift over a soft, neutral background, and stay lifted while their menu is open. Toggles are filled when on, outlined when off, and say why when disabled. |
| [Color](color.md) | Trying | One violet of Glint's own for what Glint does. Everything else is gray, and other colors each have one meaning. |
| [Callouts](callouts.md) | Trying | Four boxes for something to know: error, warning, info, and success. Each has one color and one icon. |
| [Navigation](navigation.md) | Trying | The header in three parts: the name, the pages in a rounded track, and the user's own things apart on the right. |
| [Notifications](notifications.md) | Trying | A bell beside your avatar. What's unread is tinted, with a dot, and fades to read once you've had it in view for a moment. |
| [Backdrop](backdrop.md) | Trying | The home page has an abstract background: a sea of violet dots that rolls slowly under the greeting, and light that follows the time of day. |
| [Glow](glow.md) | Trying | A colored light that drifts around the one thing to do on the Context page. |
| [Type](type.md) | Trying | Inter, served with Glint, with semibold, slightly tight headings and figures that line up. |
| [Diagram](diagram.md) | Trying | A database's tables as boxes, joined where one refers to another. What's chosen is violet, and the rest fades. |
| [Tables in text](tables.md) | Trying | Framed with rounded corners and lines between rows, the header row or column, or both, shaded. |

Status is **Trying** while an idea is in the playground and the app, open to change, and **Decided** once it's settled.

## Still to decide

These come up as Glint grows. Each becomes its own file when it's taken up.

- Spacing and density: how tight tables, forms, and dashboards are.
- Motion beyond lift: how dialogs, menus, and pages come and go.
- Icons: besides its [mark](brand.md), Glint draws its own small pictures today, such as the chart pictures, and icon buttons use characters such as ⋯. See [icon buttons](icon-buttons.md).
