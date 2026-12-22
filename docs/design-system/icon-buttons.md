# Icon Buttons

**Status:** Trying. See it at `/playground/design`.

An icon button shows by its icon whether it can be used: filled in while it can, outlined when it can't.

## States

| State | Looks |
|---|---|
| Enabled | Filled in. Its icon is solid, in its color. A primary icon button, such as Run, is a solid square of its color, with a white icon. |
| Hovered, or focused from the keyboard | An outline appears around it, in its own color or a little lighter, and it [lifts](lift.md). A quiet one also gains a light background of its color. |
| Pressed | As hovered, pushed down a little, as lift has it. |
| Disabled | Outlined only, in gray: a gray border, and the icon's outline with nothing filled in. It doesn't lift. |

## Why

- Filled against outlined says "can" against "can't" without reading anything, and without relying on how faded something looks, which is hard to judge on its own.
- An outline in the button's own color on hover says which button a click goes to, and what kind of action it is: red for removing something, blue for the main action, gray for everything else.

## Rules

- **Every icon button follows this,** whatever its variant. Quiet icon buttons, such as the ⋯ menu on a row, lift and gain their outline too, unlike quiet text buttons: each is one small target, and needs saying where it is.
- **Color carries meaning.** Gray for ordinary actions, the primary color for the main one, and red for removing or deleting. Don't color an icon button for decoration.
- **Gray icons are drawn in the text's color,** which is clearer than gray, on a light page or a dark one. Their outline on hover is gray.
- **In dark mode, colored icons stay colored,** a little lighter, rather than turning white.
- **Icons are drawn to be outlined.** An icon Glint draws for a button has both a fill and a stroke, so that disabled can drop the fill and keep the shape. Mantine's own icons, and characters such as ⋯ and ×, keep their shape and turn gray.

## In the code

- The theme in `website/src/design/theme.ts` gives every `ActionIcon` the classes `glint-lift` and `glint-icon`, and sets `--glint-icon-color` to the button's color, and `--glint-icon-ink` to the text's color for a gray one.
- `website/src/design/lift.css` draws the states. The hover outline is `--glint-icon-ring`: the button's color mixed with 30% white.
- A disabled icon button's SVG shapes lose their fill, so an icon drawn with a fill and a stroke turns into its outline.

## Still open

- **Glint's own icons.** The app's icon buttons use characters such as ⋯, ×, ⠿, and +, which can't be outlined. Drawing a small set of icons with a fill and a stroke would let every disabled icon button show as an outline.
- **Toggles.** A button that's on or off, such as marking a favorite, could use the same idea: filled when on, outlined when off. That would need telling apart from disabled, perhaps by keeping its color when off.
