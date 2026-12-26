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
- **Rows lift when they hold several things.** A row in Browse has an icon, a name, a description, an owner, and its own ⋯ menu: lifting it as one rounded piece shows that all of it is one item. Items in a list of links, such as the folder tree, lift the same way. See [corners](corners.md).
- **Simple tables don't.** A table of one-line rows, such as Settings' users, groups, and content, keeps Mantine's plain hover highlight and the lines between its rows. Lifting each row there would make a quiet table restless, and its lines help the eye follow a row across.
- **Text on a dashboard doesn't lift.** It sits straight on the page, with no surface to raise, so in edit mode hovering only darkens the outline of its place and shows its buttons. It floats while it's dragged, as a chart does.
- **One lift at a time.** A button inside something that lifts, such as the ⋯ on a Browse row or the handles on a dashboard box, doesn't lift again: it only gains a background, a step darker than the row's highlight. The row or card lifts for both. Two shadows stacked look busy, and say the same thing twice.
- **Buttons joined into one lift as one.** A filter with a value and its clear button are one piece: Mantine's `Button.Group`, parted by a thin line in their own color. Hovering either half lifts the whole of it, and it stays lifted while the filter's menu is open. Each half takes only its own hover color, so it's clear which one a click goes to.
- **A card with links of its own lifts as one.** A link card in a document with a caption below it is one piece, and the caption may hold links, which can't sit inside another link. So the card and its caption lift together and open the item when clicked anywhere but on a link in the caption, and the card's name is the link the keyboard reaches, in the text's color, as a row's is.
- **A lifting row's name isn't a blue link.** The whole row is what you click, so its name is in the text's color, at medium weight, and stays that way when the row is lifted: the lift already says it's the one. A column of blue names would be noise.
- **What opened a menu stays lifted while it's open,** and so does the row or card it belongs to. With a row's ⋯ menu open, both the ⋯ button and its row stay lifted until the menu closes, so it's clear which item the menu acts on.
- **Quiet buttons and links don't.** Subtle and transparent text buttons, and links within text, only gain a background or an underline. They're small, secondary actions, often inside something that lifts itself, and lifting them too would make a page restless.
- **Icon buttons always do,** quiet ones included, with an outline in their color: see [icon buttons](icon-buttons.md).
- **Disabled never lifts,** since nothing would happen. Nor does a button while it's loading. A disabled toggle also always says why: see [icon buttons](icon-buttons.md#toggles).
- **Chosen isn't lifted.** In a set of choices, such as chart types, the chosen one is marked by its color. Lift means about to, not already.
- **The header's parts are off the page while it's scrolled,** at the pressed level, since they stay in place as it moves under them. Hovering one raises it to lifted, as anywhere: see [navigation](navigation.md).
- **What's already off the page doesn't move.** A menu or a dialog shows its height with its shadow alone.
- **Dark mode lightens too.** Shadows barely show on a dark page, so a lifted element there also lightens slightly, and gains a faint top edge as if lit from above.
- **Without motion, the shadow still says it.** With reduced motion, elements don't rise and don't animate, but the shadow still appears.

## In the code

- `website/src/design/lift.css` has the tokens and the rules. `website/src/design/theme.ts` applies them.
- The theme lifts Mantine's buttons, except subtle and transparent ones, every action icon, and radio cards. Menus, popovers, hover cards, dropdowns, and dialogs float.
- The theme also lifts every `NavLink`, as in the folder tree.
- The theme gives every `Button.Group` the class `glint-split`, which lifts it as one, and doesn't lift the buttons in it again. A filter's clear half is `ClearHalf`, in `website/src/features/filters/`.
- Anything else that's clickable takes `className="glint-lift"`, plus `glint-card` if it's card-sized. For example, the chart type card in the chart editor, and the account button in the header.
- A card with links inside it takes `className="glint-lift glint-card glint-lift-card"`, a click handler that opens it unless the click was on a link or a button, and a name that's a link with `glint-lift-card-name`, as a document's captioned link cards do in `website/src/features/documents/LinkCard.tsx`.
- A table row takes `className="glint-lift-row"`, and a click handler that opens it unless the click was on a link, a button, or a menu inside it, as Browse's rows do. Its shadow is a `filter`, `--glint-drop-lifted`, so it follows the row's rounded ends. Keyboard focus anywhere in the row lifts it, and so does an open menu inside it.
- Anything with `aria-haspopup` and `aria-expanded="true"`, as Mantine's `Menu` and `Popover` targets have while open, is drawn as lifted.
- `data-lift="floating"` holds an element at the floating level, as a dashboard box is while it's dragged. `data-lift="lifted"` and `"pressed"` hold the other levels, which the playground uses to show them side by side.
- Mantine's `shadow` sizes map onto the levels: `xs` and `sm` are lifted, and `md` and above floating.

## Still open

- **Browse as cards.** Browse's rows lift now. The design playground also shows charts as a grid of cards, and the chart playground shows real ones that way. Is that a better view, at least as an option?
- **How much.** 2px and these shadows are a first guess. Should cards rise more than buttons, as well as cast a deeper shadow?
- **Focus.** Keyboard focus lifts, and Mantine's focus ring still shows. Is the ring still needed once focus lifts?
- **Inputs.** Text boxes and selects don't lift today. Should a focused input sink into the page instead, as the opposite of lift? Sinking is kept for this, and not used for disabled things, which would read as pressed in.
- **Touch.** There's no hover on a phone, so there lift only shows while pressing, and briefly.
