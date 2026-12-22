# Icon Buttons

**Status:** Trying. See it at `/playground/design`.

An icon button is one small target with no words, so it shows where it is with [lift](lift.md) and an outline in its own color. A toggle is a button that's on or off. It also shows which by its icon: filled in when on, outlined when off.

## Plain icon buttons

| State | Looks |
|---|---|
| Enabled | As Mantine draws it. A quiet one is its icon alone. A primary one, such as Run, is a solid square of its color with a white icon. |
| Hovered, or focused from the keyboard | An outline appears around it, in its own color or a little lighter, and it lifts. A quiet one also gains a light background of its color. |
| Pressed | As hovered, pushed down a little, as lift has it. |
| Its menu open | As hovered, for as long as the menu is open, so it's clear which button the menu belongs to. It doesn't go back down until the menu closes. |
| Disabled | As Mantine draws it, grayed out. It doesn't lift. |

## Toggles

A toggle, such as marking a favorite, turns something on or off rather than doing it once.

| State | Looks |
|---|---|
| On | Its icon filled in, in its color. |
| Off | Its icon outlined, in its color, with nothing filled in. |
| Hovered, pressed | As a plain icon button: an outline in its color, and it lifts. |
| Disabled | Set into the page instead of above it: a sunken gray well with an inner shadow, and a gray icon. The icon stays filled or outlined, to show whether it's on. It never lifts. |

- **A disabled toggle always says why.** Hovering over it, or reaching it with the keyboard, shows a tooltip with the reason, such as "Only Editors can mark favorites." A toggle that can't be changed and doesn't say why looks broken.
- **Off is not disabled.** Off keeps its color and lifts on hover. Disabled is gray and sunken. The two can't be confused.

## Why

- Filled against outlined says on against off without reading anything. It doesn't rely on how faded something looks, which is hard to judge on its own.
- Sunken is the opposite of lift. Lift says "about to use", and sunken says "can't use now", so height means something in both directions.
- An outline in the button's own color on hover says which button a click goes to, and what kind of action it is: red for removing something, blue for the main action, gray for everything else.
- A plain icon button has no on or off, so filled or outlined would say nothing. Mantine's disabled look is enough for it.

## Rules

- **Every icon button lifts,** whatever its variant. Quiet icon buttons, such as the ⋯ menu on a row, lift and gain their outline too, unlike quiet text buttons.
- **What opened a menu stays lifted while the menu is open,** and so does the row or card it's in. See [lift](lift.md).
- **Toggles use `ToggleIconButton`,** never a bare `ActionIcon`. It takes `disabledReason` instead of `disabled`, so a disabled toggle can't be made without a reason.
- **Color carries meaning.** Gray is for ordinary actions, the primary color for the main one, and red for removing or deleting. Don't color an icon button for decoration.
- **Gray icons are drawn in the text's color,** which is clearer than gray on a light page or a dark one. Their outline on hover is gray.
- **In dark mode, colored icons stay colored,** a little lighter, rather than turning white.
- **A toggle's icon is drawn to be outlined.** It has both a fill and a stroke, so off can drop the fill and keep the shape.

## In the code

- The theme in `website/src/design/theme.ts` gives every `ActionIcon` the classes `glint-lift` and `glint-icon`. It sets `--glint-icon-color` to the button's color, and for a gray one, `--glint-icon-ink` to the text's color.
- `website/src/design/lift.css` draws the states. The hover outline is `--glint-icon-ring`: the button's color mixed with 30% white. A button with `aria-haspopup` and `aria-expanded="true"` is drawn as hovered. Mantine's `Menu` and `Popover` targets set these while open.
- `website/src/components/ToggleIconButton.tsx` is the toggle:
  - It sets `aria-pressed`, and adds `glint-toggle`, whose SVG shapes lose their fill when off.
  - Given `disabledReason`, it sets `aria-disabled` and `data-disabled` rather than `disabled`, so its tooltip still shows.
  - Disabled toggles use `--glint-shadow-embedded` and `--glint-embedded-surface`.

## Still open

- **Glint's own icons.** The app's icon buttons use characters such as ⋯, ×, ⠿, and +. A small set of drawn icons would look more even, and toggles need them.
- **Other sunken things.** Should a focused text box sink into the page too, as a disabled toggle does?
