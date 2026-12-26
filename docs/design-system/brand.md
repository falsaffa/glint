# Brand

**Status:** Trying. See it at `/playground/design`, in the header, and in the browser's tab.

Glint's mark is a glint of light: a white, four-pointed star on a violet tile. The loader is the same star over a wave of dots, like the ones on the home page's [backdrop](backdrop.md), that light passes along.

## The mark

| Where | What |
|---|---|
| The header | The mark at 20 pixels, with the name beside it, so there's room around them in their [pill](navigation.md). |
| The pages before it, such as an invitation | The mark at 24 pixels, with the name beside it. |
| The sign-in page | The mark at 44 pixels, beside the page's heading, which is the name. |
| The browser's tab, bookmarks, and history | `favicon.svg`, or `favicon.ico` where a browser can't use that. |
| An iPhone or iPad's home screen | `apple-touch-icon.png`, a full square, since the device rounds its corners. |

- **The name is text.** Beside the mark, "Glint" is always text on the page, in Inter, never part of a picture. It can then be read aloud, found, and selected, and takes the page's color.
- **The mark keeps its own colors,** in light and dark: the tile is `#8855e4`, and the star is white. The tile is a little different from the [colors](color.md) of buttons, which differ between light and dark so that text on them reads.

## The loader

There's one loader, wherever Glint waits for something and doesn't know how long it will take: a page, a chart, a menu, a button.

| | Light page | Dark page | On a button |
|---|---|---|---|
| Star | `#8855e4` | White | The button's text |
| Dots | `#8855e4` | `#8855e4` | The button's text |
| Dots in the light | `#3d1a80` | `#f3ebff` | The button's text |

- **Use Mantine's `Loader`, or `loading` on a button.** The theme makes them this one. Never draw another.
- **Simpler when small.** Below 30 pixels, three rows of nine dots would each be less than a pixel wide, so there's one row of five, larger.
- **Label it,** such as `aria-label="Loading groups"`, unless text beside it says the same. Without a label, it's hidden from screen readers.
- **Still, for people who ask for less motion.** The star and dots show, and don't move.
- **An outline instead, where the page's shape is known.** The Home, Browse, and Context pages show gray outlines of what's coming, so nothing moves when it arrives. They aren't loaders, and stay as they are.

## In the code

- `website/src/design/brand.tsx` has `Mark`; `Brand`, the mark with the name; and `BrandLoader`, which `base.ts` gives to Mantine's `Loader`. Only `base.ts` uses `BrandLoader`.
- `website/src/design/brand.css` has the loader's colors, `--glint-loader-dot`, `--glint-loader-lit`, and `--glint-loader-star`, and its motion.
- `website/public/` has the icons, served from Glint's own address like everything else, and `website/index.html` names them.

## Still open

- **Installing Glint as an app.** It needs a web manifest, which Glint's Content-Security-Policy doesn't allow a page to load today.
