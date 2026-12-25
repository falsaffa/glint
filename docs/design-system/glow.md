# Glow

**Status:** Trying. See it on the Context page, and at `/playground/design`.

The Context page has a colored light that drifts slowly around the one thing to do there: the search, or the card that says how to start when there's nothing to search yet. A softer light in the same colors covers the top of the page, behind its title and the header.

## Why

- Context isn't a list like Browse. It's what people and their AI apps go by, and landing on it should feel like somewhere different.
- People already know a glow like this from AI products, so it suggests that this page is part of how AI apps use Glint.
- It draws the eye to the search, which is the quickest way to a word's meaning.

## How it looks

- **The colors** are Glint's violet and the lights of the home page's [backdrop](backdrop.md): pink, peach, indigo, and sky blue. The two pages look related, and nothing new joins the palette.
- **The light** spreads softly from behind, with a thin edge in the same colors. It takes 24 seconds to come around, and gets brighter while someone types.
- **The list below is plain,** as in Browse, so the words are easy to read.

## Rules

- **Only on the Context page, and one at a time.** If everything glowed, nothing would stand out. With the backdrop, it's an exception to [color](color.md)'s rule that color is never decoration.
- **Text never sits on it.** What glows has a solid surface. The light at the top of the page is faint enough to read a title on, in light and dark.
- **It says nothing.** It's hidden from screen readers, and nothing depends on seeing it.
- **It moves slowly, or not at all.** For anyone who asks their computer for less motion, it keeps still.

## In the code

- `website/src/components/Glow.tsx` puts the light around what's inside it.
- `website/src/design/glow.css` has its colors and strength, as `--glint-glow-…` tokens, and the light at the top of the page. Only a transform moves, which the browser does without drawing anything again.

## Still open

- **An entry's own page** is plain. It might have the light at the top too.
- **Who chooses it.** As with the backdrop, an organization might want its own colors here.
