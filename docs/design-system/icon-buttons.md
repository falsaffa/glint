# Icon Buttons

**Status:** Trying. See it at `/playground/design`.

An icon button is one small target with no words, so it shows where it is with [lift](lift.md) over a soft background. Its color stays in its icon. A toggle is a button that's on or off, and shows which by its icon: filled in when on, outlined when off.

## Plain icon buttons

| State | Looks |
|---|---|
| Enabled | As Mantine draws it. A quiet one is its icon alone. A primary one, such as Run, is a solid square of its color with a white icon. |
| Hovered | It lifts. A quiet one gains a soft, neutral background, never a tint of its color. A primary one darkens a little, as Mantine has it. |
| Focused from the keyboard | As hovered, with Mantine's focus ring drawn in the button's own color, a little lighter. |
| Pressed | As hovered, pushed down a little, as lift has it. |
| Its menu open | As hovered, for as long as the menu is open, so it's clear which button the menu belongs to. |
| Disabled | As Mantine draws it, grayed out. It doesn't lift. |

## Toggles

A toggle, such as marking a favorite, turns something on or off rather than doing it once.

| State | Looks |
|---|---|
| On | Its icon filled in, in its color. |
| Off | Its icon outlined, in its color, with nothing filled in. |
| Hovered, pressed | As a plain icon button: it lifts over the neutral background, and stays filled or outlined. |
| Disabled | As any disabled icon button, grayed out, and still filled or outlined to show whether it's on. |

- **A disabled toggle always says why.** Hovering over it, or reaching it with the keyboard, shows a tooltip with the reason, such as "Only Editors can mark favorites." A toggle that can't be changed and doesn't say why looks broken.
- **Hover never fills a toggle with color,** so hovered can't be mistaken for on.

## Why

- One signal on hover is enough. A tinted background, a colored outline, a shadow, and a rise all at once made a small button look loud, and a red or yellow one look like an alert.
- Filled against outlined says on against off without reading anything. It doesn't rely on how faded something looks, which is hard to judge on its own.
- A plain icon button has no on or off, so filled or outlined would say nothing.
- Pressed-in has long meant "on" for toggle buttons, so a disabled toggle isn't drawn sunken: that would read as on.

## Rules

- **Every icon button lifts,** whatever its variant, except inside something that lifts itself, such as a row in Browse. There it only gains its background: see [lift](lift.md), one lift at a time.
- **What opened a menu stays lifted while the menu is open,** and so does the row or card it's in.
- **Toggles use `ToggleIconButton`,** never a bare `ActionIcon`. It takes `disabledReason` instead of `disabled`, so a disabled toggle can't be made without a reason.
- **What's done to a whole page uses `HeaderIconButton`,** such as Share, Refresh, Settings, and Edit on a dashboard, and Share, New folder, and the plus that opens New on a folder. They're quiet, except the page's main action, which is primary and comes last. A tooltip always names it, or says why it's off.
- **Color carries meaning,** as [color](color.md) has it. Gray for ordinary actions, Glint's own color for the main one, and red for removing or deleting. Don't color an icon button for decoration.
- **Gray icons are drawn in the text's color,** which is clearer than gray on a light page or a dark one.
- **In dark mode, colored icons stay colored,** a little lighter, rather than turning white.
- **A toggle's icon is drawn to be outlined.** It has both a fill and a stroke, so off can drop the fill and keep the shape.

## In the code

- The theme in `website/src/design/theme.ts` gives every `ActionIcon` the classes `glint-lift` and `glint-icon`. It sets `--glint-icon-color` to the button's color, `--glint-icon-ink` to the text's color for a gray one, and a quiet one's hover background, `--ai-hover`, to `--glint-icon-hover`.
- `website/src/design/lift.css` draws the states:
  - `--glint-icon-hover` is Mantine's neutral hover color, and a step darker inside a row or card, so it still shows over their highlight.
  - The focus ring is `--glint-icon-ring`: the button's color mixed with 30% white.
  - A button with `aria-haspopup` and `aria-expanded="true"` is drawn as hovered. Mantine's `Menu` and `Popover` targets set these while open.
- `website/src/components/ToggleIconButton.tsx` is the toggle:
  - It sets `aria-pressed`, and adds `glint-toggle`, whose SVG shapes lose their fill when off.
  - Given `disabledReason`, it sets `aria-disabled` and `data-disabled` rather than `disabled`, so its tooltip still shows.
- `website/src/components/HeaderIconButton.tsx` is a button at the top of a page. Its label is its tooltip, which also shows on keyboard focus, and its name for screen readers. Inside a `Menu.Target` it opens the menu.

## Still open

- **Glint's own icons.** The app's icon buttons use characters such as ⋯, ×, ⠿, and +. A small set of drawn icons would look more even, and toggles need them.
