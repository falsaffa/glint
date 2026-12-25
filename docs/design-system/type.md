# Type

**Status:** Trying. See it at `/playground/design`.

Glint is set in Inter, served with the app. Headings are semibold and a little tight, and figures in tables line up in columns.

## The scale

| Style | Size | For |
|---|---|---|
| Heading 1 | 28px, semibold | A page's title, such as a folder's name in Browse. |
| Heading 2 | 22px, semibold | A section of a page. |
| Heading 3 | 18px, semibold | A group within a section. |
| Heading 4 | 16px, semibold | A card or a dialog. |
| Body | 16px, regular | Text. Mantine's default. |
| Small | 14px or 12px | Table cells, notes, and what's muted, such as who saved something and when. |

## Why

- Inter is drawn for screens, stays clear at small sizes, and has figures of equal width, which an analytics app needs: numbers in a column should line up.
- It's served with Glint, from the `@fontsource-variable/inter` package, rather than fetched from a font service. It looks the same on every computer, and a customer's instance never calls anyone else to show a page.
- Mantine's default headings are large for an app made of tables and forms. A smaller scale leaves room for the content.

## Rules

- **The home page's greeting and the Context page's title are larger,** 40px, or 30px on a phone. Both open a page that welcomes people. Nothing else is that size.
- **Use `Title` with the right `order`** for headings, and `size` only to make one look smaller than its place, as the playground's own title does.
- **Tables use tabular figures,** which the theme sets for every `Table`. Elsewhere, set `font-variant-numeric: tabular-nums` where numbers change in place, such as a running count.
- **Medium weight, 500, marks a name** in a list, such as a row's name in Browse. Bold is for headings.
- **Text people write goes one step down.** In Markdown on a dashboard, `#` is Heading 2's size, `##` Heading 3's, and `###` and below Heading 4's, so nothing in it outranks the dashboard's name. Their `order` follows on from the name's too, so a screen reader reads them as parts of the dashboard. Everything else is Body.
- **Charts use Inter too.** `compile.ts` names it first, so a chart's labels match the page around it.
- **Charts in AI apps use the system's font,** unless the computer has Inter. Their page loads nothing, and carrying the font would make it larger.

## In the code

- `website/src/main.tsx` imports `@fontsource-variable/inter`.
- `website/src/design/base.ts` sets `fontFamily`, and the heading sizes and weight. `theme.ts` adds a letter spacing of -0.011em on `Title`, and tabular figures on `Table`.
- `website/src/components/Markdown.tsx` draws Markdown with Mantine's components, and `website/src/design/text.css` spaces them. Import it lazily: it's a fair amount of code.

## Still open

- **A chart drawn before the font loads** keeps the fallback font until it's drawn again.
- **Body size.** 16px is Mantine's default. Dense pages, such as Settings, might read better at 14px.
- **Monospace.** SQL and JSON use Mantine's default monospace. A matching one, such as JetBrains Mono, would sit better beside Inter.
