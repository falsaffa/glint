# 014: Text on dashboards

Status: Draft

## Goal

A dashboard can say what its charts mean: a heading over a group of them, a note on how a number is worked out, a link to the plan. A **text section** is written in Markdown and sits on the grid beside the charts, moved and resized the same way.

It's plain text on the page, with no background or border, so it reads as part of the dashboard rather than as another box.

## Requirements

### On the dashboard

- A text section shows its Markdown rendered in Glint's own type, straight on the page. It has no title, border, background, or shadow.
- Its text starts at the top left of its place, flush with the edges of the charts above and below it.
- Text taller than its place scrolls inside it. A soft fade at the bottom edge shows there's more, since some computers hide scrollbars. The keyboard can scroll it too.
- A long line of code or a wide table scrolls sideways by itself, without moving the text around it.
- Below 768 pixels wide, where charts stack in one column, a text section is as tall as its text and doesn't scroll. It keeps its place in the reading order.
- Everyone who can see the dashboard sees its text, Viewers included.

### What can be written

Standard Markdown, with the common additions from GitHub:

| Written | Shown as |
|---|---|
| `#` to `######` | Headings |
| `**bold**`, `*italic*`, `~~struck~~` | The same |
| `-` or `1.` | Lists, which can be nested |
| `- [ ]`, `- [x]` | A checklist, which can only be changed by editing the text |
| `` `code` `` and ```` ``` ```` | Code, inline or as a block in monospace. It isn't colored by language |
| `>` | A quote |
| Tables with `\|` | A table |
| `---` | A line across |
| `[text](address)`, or a bare address | A link |

- **Headings** use the sizes in the [type scale](../design-system/type.md), one step down, so nothing on a dashboard is larger than the dashboard's own name: `#` is Heading 2 (22px), `##` Heading 3 (18px), and `###` and below Heading 4 (16px). Everything else is body text.
- **Links** in this Glint, such as `/dashboards/…`, open in the same tab, and ask first if there are unsaved changes. Others open in a new tab. Only web and email links work: any other kind shows as plain text.
- **Images** aren't loaded. The image's description shows as a link to it instead. Loading one would call another company's server from every viewer's browser, and Glint never calls anyone else to show a page.
- **HTML** isn't rendered. It shows as it was typed.

### Editing

Only in the dashboard's edit mode.

- **Add chart** becomes **Add**, with **New chart**, **Copy a saved chart…**, and **Text**.
- **Text** adds a section at the bottom, across the full width and 4 boxes high, ready to type in.
- A text section is written in place. The pencil, or a double-click on the text, swaps it for its Markdown in a text box of the same size. Clicking elsewhere, or Escape, shows it rendered again.
- What's typed is part of the dashboard's draft at once. **Save** saves it with everything else, and **Cancel** drops it, as for charts.
- In edit mode a dashed outline shows the section's place. Its handle to move it, its pencil, Duplicate, and Remove float over its top right corner, and its resize handle sits in the bottom right one. They show while it's pointed at, has keyboard focus, or is being written, and always on a touch screen. They float so that the text keeps the same size and place as when viewing.
- It moves and resizes just as a chart does: with the mouse or the arrow keys, snapped to the grid, pushing others down and floating up. While dragged, it has the page's background, so it stays readable over what it passes.
- It can be as little as 2 boxes high, where a chart needs 4, so a heading doesn't leave a gap under it. Its other limits are a chart's: 4 to 32 boxes wide, and at most 48 high.
- A section with nothing in it says "Empty text" in edit mode, and is left out when the dashboard is saved.
- A dashboard holds at most 50 text sections, besides its 50 charts. Each holds at most 10,000 characters. The text box says how many are left once there are fewer than 500.
- **Save as…** copies text sections with the charts.

### Elsewhere

- **Search** finds a dashboard by its text, and shows the part that matched under the dashboard's name, without the Markdown marks. It ranks with a match in the description.
- **Browse** still counts only charts. Deleting a dashboard says "its 3 charts and its text" if it has any.
- **Refresh**, filters, and running queries have nothing to do with text sections. A dashboard with only text has nothing to refresh, so Refresh is off.
- **AI apps** can read, add, and change text sections through the dashboard tools they already have.

### Not in this pass

- Numbers or filter values from a query inside the text.
- Images, even uploaded ones, and embedded pages.
- A toolbar for formatting.
- Colors, text alignment, and backgrounds.
- Links to a place within a dashboard.

## Design

### Rendering

`react-markdown` with `remark-gfm`, both new dependencies under the MIT license. Each piece of Markdown becomes one of Mantine's own components (`Title`, `Text`, `List`, `Code`, `Blockquote`, `Table`, `Anchor`, `Divider`, `Checkbox`), so the text takes its look from the theme and the UI rule holds.

It was tried before writing this:

| Checked | Found |
|---|---|
| `<script>`, `<img onerror>`, and other HTML | Shown as text, never run |
| Links to `javascript:` and `data:` | The address is removed |
| Images | Loaded from other servers by default, so Glint replaces them, as above |
| Size | 51 KB compressed |
| 10,000 characters | About 35 ms to render |

- It builds React elements and never HTML strings, which keeps the rule that text goes into text nodes.
- It's loaded only by dashboards that have text, so others don't get slower.
- A section renders again only when its own text changes, not while something is dragged.
- **Writing a Markdown renderer** in Glint was ruled out: the format has many corner cases, and mistakes in it are security holes.

The component is `website/src/components/Markdown.tsx`, on its own, so that descriptions or AI answers could use it later. It's added to `/playground/design`, and to the type page of the design system.

### Glint database

One migration, adding `dashboard_texts`: its ID, its dashboard, the Markdown, and its column, row, width, and height.

- It's a table of its own, since a chart's connection, SQL, config, and filters don't apply to it.
- Rows go with their dashboard. Check constraints keep them on the grid, as for charts, with a height from 2.
- It's added to `backend/internal/search/kinds.go` as part of dashboards, which the test for new tables asks for.

### API

- A new message, `DashboardText`: `id`, `markdown`, and `place`. `Dashboard` and `DashboardInput` each get `repeated DashboardText texts`.
- IDs work as a chart's do: one that isn't already the dashboard's is replaced.
- `UpdateDashboard` replaces text sections along with charts, so leaving them out removes them. Its comment, which AI apps read, says so.
- The server refuses empty text, text that's too long, more than 50 sections, places off the grid, and anything that overlaps, whether chart or text.
- It stores the Markdown as written, and never turns it into HTML.
- `SearchResult` gets `text_match`: the part of a dashboard's text that matched. The marks are removed by a small function in `backend/internal/search`. It only has to read well, since the website shows the result as plain text.

### Website

- The grid already takes anything with a place, so `DashboardGrid` stays as it is, apart from letting a stacked item be as tall as its content.
- In `layout.ts`, the least height comes from the item rather than being the same for all.
- A new `TextSection.tsx` beside `DashboardBox.tsx`. Its Markdown is written in Mantine's `Textarea`, not CodeMirror: there's no syntax to check.
- `docs/design-system/lift.md` gains a line: a text section doesn't lift on hover, since it has no surface to raise. It floats only while it's dragged.

## Build Order

Each step is its own branch.

1. **Storing text.** The migration, API, checks, and search.
2. **Showing and editing it.** The Markdown component, the section on the grid, edit mode, the playground, and the design system.

## Acceptance Criteria

- [ ] A text section can be added, written, moved, resized, duplicated, and removed, with the mouse and with the keyboard alone.
- [ ] Everything in the table above renders in Glint's type, in light and dark, with no background or border around the section.
- [ ] Text longer than its place scrolls inside it and shows there's more. A wide table or a long line of code scrolls by itself.
- [ ] Charts and text push each other down and float up as charts do now, and the server refuses any that overlap.
- [ ] HTML shows as text, unsafe links do nothing, and no request leaves Glint because of what a text says.
- [ ] Cancel drops changes to text, Save keeps them, and Save as… copies them. Leaving with unsaved text asks first.
- [ ] In a narrow window, a text section shows in full, in order.
- [ ] Viewers see text and can't change it.
- [ ] Search finds a dashboard by its text, and only for people who can see the dashboard.
- [ ] A dashboard without text doesn't load the Markdown library.
- [ ] An AI app can add a text section to a dashboard and read it back.

## Open Questions

1. **Heading sizes:** should `#` be 22px, so that nothing outranks the dashboard's name, as above, or the full Heading 1 size of 28px?
2. **Writing in place:** is typing the Markdown in the section itself right, as above, or would a dialog with the Markdown and a preview side by side be better?
3. **Images:** is it right to leave them out for now?
