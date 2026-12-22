# Lift

**Status:** Trying. See it in Browse, and at `/playground/design`.

What you're about to use comes off the page. Hovering over a button, a card, a row, or a folder in the tree, or reaching it with the keyboard, raises it with a shadow, so it stands apart from what's around it and it's clear what a click will do. Pressing it pushes it down a little, but not back onto the page: it stays just off it, with a tighter, stronger shadow.

## Why

- A page of charts, tables, and forms has many things that look alike. Lift picks out the one under the pointer without changing its color or size, so nothing shifts around it.
- A shadow is how paper behaves: what you pick up rises. It needs no explaining.
- It gives the whole app one sense of height. What you can use sits on the page, what you're about to use rises a little, and menus, dialogs, and what you're dragging float highest.

## Levels

| Level | When | Token |
|---|---|---|
| Page | At rest. Everything starts here. | none |
| Lifted | Hovered, or focused from the keyboard. | `--glint-shadow-lifted`, and `--glint-shadow-lifted-card` for cards |
| Pressed | While being clicked. | `--glint-shadow-pressed`, and `--glint-shadow-pressed-card` for cards |
| Floating | Menus, popovers, dialogs, and anything being dragged, for as long as they're there. | `--glint-shadow-floating` |

- A lifted element rises 2px, and a dragged one 4px. A pressed one comes down to 1px, still off the page, and its shadow gets shorter and darker, as a shadow does when something nears the surface. So a press feels like pushing on something held up, not like it landing.
- It takes 140ms, easing out, so it feels like a response, not an animation.
- Cards get a deeper shadow than buttons: on a larger surface, a button's shadow is too faint to read.

## Rules

- **Lifting is a promise.** Only what does something when clicked lifts, and all of it does: a row that lifts opens when clicked anywhere, not only on its name. A card that only shows something stays flat, with its border.
- **Rows and list items lift too.** A table row that opens something, such as a folder or a chart in Browse, and an item in a list of links, such as the folder tree, are highlighted and lift as one rounded piece. See [corners](corners.md).
- **Quiet buttons and links don't.** Subtle and transparent text buttons, and links within text, only gain a background or an underline. They're small, secondary actions, often inside something that lifts itself, and lifting them too would make a page restless.
- **Icon buttons always do,** quiet ones included, with an outline in their color: see [icon buttons](icon-buttons.md).
- **Disabled never lifts,** since nothing would happen. Nor does a button while it's loading.
- **Chosen isn't lifted.** In a set of choices, such as chart types, the chosen one is marked by its color. Lift means about to, not already.
- **What's already off the page doesn't move.** A menu or a dialog shows its height with its shadow alone.
- **Dark mode lightens too.** Shadows barely show on a dark page, so a lifted element there also lightens slightly, and gains a faint top edge as if lit from above.
- **Without motion, the shadow still says it.** With reduced motion, elements don't rise and don't animate, but the shadow still appears.

## In the code

- `website/src/design/lift.css` has the tokens and the rules. `website/src/design/theme.ts` applies them.
- The theme lifts Mantine's buttons, except subtle and transparent ones, every action icon, and radio cards. Menus, popovers, hover cards, dropdowns, and dialogs float.
- The theme also lifts every `NavLink`, as in the folder tree.
- Anything else that's clickable takes `className="glint-lift"`, plus `glint-card` if it's card-sized. For example, the chart type card in the chart editor, and the account button in the header.
- A table row takes `className="glint-lift-row"`, and a click handler that opens it unless the click was on a link, a button, or a menu inside it, as Browse's rows do. Its shadow is a `filter`, `--glint-drop-lifted`, so it follows the row's rounded ends. Keyboard focus anywhere in the row lifts it.
- `data-lift="floating"` holds an element at the floating level, as a dashboard box is while it's dragged. `data-lift="lifted"` and `"pressed"` hold the other levels, which the playground uses to show them side by side.
- Mantine's `shadow` sizes map onto the levels: `xs` and `sm` are lifted, and `md` and above floating.

## Still open

- **Browse as cards.** Browse's rows lift now. The playground also shows charts as a grid of cards. Is that a better view, at least as an option?
- **Other tables.** Only Browse's rows lift so far. Settings' tables of users and groups, and Settings › Content, could too where a row opens something.
- **How much.** 2px and these shadows are a first guess. Should cards rise more than buttons, as well as cast a deeper shadow?
- **Focus.** Keyboard focus lifts, and Mantine's focus ring still shows. Is the ring still needed once focus lifts?
- **Inputs.** Text boxes and selects don't lift today. Should a focused input sink into the page instead, as the opposite of lift?
- **Touch.** There's no hover on a phone, so there lift only shows while pressing, and briefly.
