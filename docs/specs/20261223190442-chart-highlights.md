# Chart highlights

Status: Draft

## Goal

A chart often has a stretch that matters more than the rest: the two months of a promotion, the week a site was down, the quarter a new price started. Today the only way to point at it is to say so beside the chart.

After this change, a bar or line chart can **highlight** part of itself: a shaded span across the chart, in a chosen color, with a short label on it and a note that shows on hover. Someone marks it by dragging across the chart in the editor, or by choosing the dates in the form. It's saved with the chart, so it shows wherever the chart does.

## Words

- **Highlight:** a span along the X axis that a chart marks, from one X value to another, such as March to April. It can be a single value, such as one day.
- **Label:** a few words drawn on the highlight, such as "Spring promotion".
- **Note:** a longer explanation, shown when someone points at the highlight, such as "20% off everything, emailed to the whole list".

## Requirements

### What a highlight is

- A **series chart**, bars or lines, vertical or horizontal, can have up to 20 highlights. Other types of chart can't yet.
- Each has:
  - **From** and **to**: X values, such as `2026-03-01` and `2026-04-01` on a time axis, `"Tuesday"` and `"Thursday"` on a category axis, or `10` and `20` on a number axis. To can be the same as From, for one value.
  - A **label**, optional, at most 50 characters.
  - A **note**, optional, at most 500 characters.
  - A **color**, optional. The default is gray, since color carries meaning in Glint and a highlight shouldn't look like a series. Any chart color works, including `"positive"` and `"negative"`, through `configColor` as every other color in a config does.
- Highlights only add to how the chart looks. They don't change its data, its totals, or what Analyze works out.

### How it looks

- A highlight is a band the full height of the plot, behind the bars and lines and in front of the grid lines, so it never hides a value.
- **It covers whole values.** A band from March to April covers all of March's bar and all of April's, not from the middle of one to the middle of the other. On a line, it reaches halfway to the values on either side. A single day's highlight is as wide as that day.
- Its fill is the color, faint enough that bars and lines inside it keep their contrast. Its two edges are thin lines in the same color, so that two highlights side by side are told apart.
- **The label** sits at the top of the band, inside the plot, in the chart's text color, never the band's color, so it reads on every color. A label that doesn't fit the band's width is cut short with an ellipsis. A band too narrow for any label shows none. On a horizontal chart, the label is at the band's start.
- Highlights that overlap are both drawn, the later one on top, and both are named in the tooltip.
- In dark mode the fill and edges come from the dark theme's version of the color.
- **Zooming** moves and clips highlights with the values. A highlight wholly outside the data shown isn't drawn.

### Hovering

- With the chart's tooltip on, the tooltip for an X value inside a highlight starts with the highlight's color, label, and note, then the values as usual.
- Pointing at a label, or at an empty part of the band, shows the same.
- On a touch screen, tapping does the same as pointing.
- With the tooltip off, pointing at a label still shows its note.
- A highlight with neither a label nor a note adds nothing to the tooltip.

### Making one in the editor

Anyone who can edit the chart can add, change, and remove its highlights, in the chart editor. Viewers see them, but can't change them.

- **By dragging.** Above the chart's preview, a **Highlight** button switches the preview to marking. In marking mode:
  - The pointer is a crosshair, and the preview's tooltip and zoom pause, so a drag only marks.
  - Dragging across the chart shades the span as it grows, snapping to whole values. Letting go opens a small box beside it with **Label**, **Note**, and **Color**, already focused on the label.
  - **Add** saves it to the draft, and marking mode ends. **Cancel**, Escape, or a click outside adds nothing.
  - A click without a drag marks the one value under the pointer.
- **By clicking one.** Outside marking mode, clicking a highlight in the preview opens the same box for it, with **Remove** too.
- **In the form.** A **Highlights** section, beside **Reference lines**, lists each highlight with its From, To, Label, Note, and Color. From and To offer the X values in the current result, and accept others typed in. **Add a highlight** adds one over the latest value, ready to change.
  - The form is also the way to make one with the keyboard.
- Changes are part of the chart's draft, saved with **Save** and dropped with **Cancel**, as every other setting is.

### When the data changes

- A chart's data changes with new results, dashboard filters, and chart filters. Highlights keep their values.
- Part of a highlight outside the data is clipped. A highlight wholly outside isn't drawn, and its entry in the form says "Not in the current result". This isn't a chart warning: a filtered dashboard showing only last week shouldn't warn about a highlight in March.
- On a category axis, the band covers From, To, and whatever is shown between them, in the chart's order. If From or To isn't in the result, the highlight isn't drawn, and the form says which.

### Everywhere else

- Highlights show wherever the chart does: its own page, dashboards, shared charts, and screenshots.
- They're in the chart's JSON and its published schema, so the JSON editor suggests them and AI apps can add them, such as "highlight the March promotion on this chart", with no new API.
- **Search** finds a chart by its highlights' labels and notes, as it finds one by its description.

## Design

### The config

`highlights` is a new field of a series chart, beside `referenceLines`. Adding it keeps the config at version 1, since every chart without it stays as it is.

```json
"highlights": [
  {
    "from": "2026-03-01",
    "to": "2026-04-01",
    "label": "Spring promotion",
    "note": "20% off everything, emailed to the whole list.",
    "color": "#f2a600"
  }
]
```

- `from` and `to` are strings or numbers, read as the X axis reads its values: dates on a time axis, the values themselves on a category axis, numbers on a number axis.
- The config's checks refuse a `to` before `from` on a time or number axis, a number on a time axis, and more than 20.
- After changing the config, `make generate` updates the schema, and the form gets its fields, since a test fails for a setting without one.

### The website

- `compile.ts` draws each highlight with an ECharts mark area of its own, behind the series, as it draws reference lines with mark lines. No other file knows how.
- Covering whole values means widening each end by half a step: half a bar's slot on a category axis, and half the time to the neighboring value on a time axis.
- The tooltip's text goes through the chart's tooltip code, in text nodes, never HTML.
- Marking mode is part of `ChartPreview`, in the editor only. `EChart.tsx` reports where a drag started and ended as X values, so the editor never deals with ECharts.

### Search

- Search's query for charts reads the labels and notes from `config->'highlights'` into its `texts`, which are empty for charts today, as it reads a dashboard's text sections.

### Tests

- Chart tests compile each case: a time axis, categories, numbers, a single value, horizontal, clipped by zoom, outside the data, and overlapping.
- A new sample, "Sales with a promotion", in `website/src/charts/samples/`, which the gallery, the tests, and a new pair of screenshots, light and dark, use.
- An end-to-end journey: an editor drags across two months of a line chart, labels the highlight, and saves. After a reload, the band shows on the chart and on a dashboard, and hovering it shows the note.

## Acceptance Criteria

- [ ] A series chart, bars or lines, shows up to 20 highlights, each covering whole values, with its label on it.
- [ ] Hovering a highlight shows its label and note, in the tooltip or on its own.
- [ ] An editor marks a highlight by dragging across the preview, or adds one in the form, and changes or removes it by clicking it.
- [ ] Highlights are saved with the chart, and show on dashboards and shared charts.
- [ ] Highlights outside the data aren't drawn, and the form says so.
- [ ] Search finds a chart by a highlight's label.
- [ ] Its screenshots are checked in light and dark mode.
- [ ] Its main journey has an end-to-end test.

## Build Order

1. **Highlights in the config.** The field, its checks and form fields, drawing them, the tooltip, the sample, and the screenshots.
2. **Marking by dragging.** The Highlight button, marking mode, the box, and clicking a highlight to change it. Search, and the end-to-end journey.

## Not in this pass

- **Highlights in documents.** A document could add highlights to a chart it shows without changing the chart, as an override. They'd use the same highlight object, so this pass keeps it self-contained. To be discussed separately.
- **Spans along Y**, such as a target zone between two values. Reference lines cover single targets for now.
- **Dates that move or repeat**, such as "the last 30 days" or "every December".
- **Other types of chart**, such as scatter and distribution charts, whose X axes could take highlights the same way.
- **A highlight on one series only**, such as one line in a split chart. A highlight is the whole chart's.

## Decisions to Confirm

1. **Highlights belong to the chart.** They're part of its config, so everyone who sees the chart sees them, and only people who can edit it can change them. Marking up a chart without changing it waits for documents.
2. **Along X only,** from one value to another. Most "look at this part" moments are about a stretch of time.
3. **Gray by default,** so a highlight doesn't look like a series, with any chart color as a choice.
4. **The label on the band, the note on hover.** A short label reads at a glance; the note has room to explain without covering the chart.
5. **Highlights outside the data are hidden quietly,** on the chart, and named only in the form, since filters often leave them out on purpose.
6. **Search includes labels and notes,** so searching for "Black Friday" finds the chart that marks it.
