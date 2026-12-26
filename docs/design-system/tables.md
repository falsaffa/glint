# Tables in Text

**Status:** Trying. See it in a document, and at `/playground/design`.

A table that people write, in a document or in text on a dashboard, is framed: a line around it with [rounded corners](corners.md), a line between its rows, and its header row, its header column, or both, shaded. Each cell's text lines up left, center, or right, as it was written.

## Why

- A table written among paragraphs needs an edge of its own, or its columns read as stray words lined up.
- Shading says which cells name the others, without bold text alone doing it. A table can be read across or down, so either its first row or its first column can be the headers, or both.
- Figures line up on the right, so their digits do, and words on the left. Every cell starts on the left, headers too, and people choose otherwise, since only they know which is which.

## Rules

- **The frame is the table's own border,** so a framed table is exactly as wide as the text, as the unframed one was.
- **Headers are shaded and semibold,** in a gray a step off the page, in light and dark. Nothing else in the table is.
- **Only headers are shaded.** No striped rows, and no shading on hover: these tables don't [lift](lift.md), so they keep their lines.
- **Written as it reads.** The editor draws its tables with the same class, so nothing moves between writing and reading.
- **A table is part of its text.** It's as far from the paragraphs around it as they are from each other, not as far as a chart is.
- Tables that show query results, such as a table chart, aren't tables in text: they keep their own look.

## In the code

- `website/src/design/table.css` draws `.glint-table`, with `--glint-table-line`, `--glint-table-header`, and `--glint-table-radius`.
- `Markdown` gives its tables the class, and so does a document's `DocumentTable` and the editor's table.

## Still open

- **Lines between columns.** Rows have lines and columns don't. A wide table of figures might read better with both.
