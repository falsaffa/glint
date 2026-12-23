# Chart highlights

Status: Built

## Goal

A chart often has a part that matters more than the rest: the two months of a promotion, the week a site was down, the quarter a new price started, or the range a value should stay in. Today the only way to point at it is to say so beside the chart.

After this change, a bar or line chart can **highlight** part of itself: a shaded band across the chart, in a chosen color, with a short label on it and a note that shows on hover. A band can run along X, such as March to April, or along Y, such as a target zone from 95 to 105. Someone marks it by dragging across the chart in the editor, or by choosing its values in the form. It's saved with the chart, so it shows wherever the chart does.

## Words

- **Highlight:** a band a chart marks, from one value to another along one of its axes.
  - Along **X**, it's a stretch of the chart, such as March to April. It can be a single value, such as one day.
  - Along **Y**, it's a **zone**, such as a target of 95 to 105.
- **Label:** a few words drawn on the highlight, such as "Spring promotion" or "Target".
- **Note:** a longer explanation, shown when someone points at the highlight, such as "20% off everything, emailed to the whole list".

## Requirements

### What a highlight is

- A **series chart**, bars or lines, vertical or horizontal, can have up to 20 highlights, along X and Y together. Other types of chart can't yet.
- Each has:
  - **Along:** X or Y. The default is X.
  - **From** and **to**:
    - Along X, X values: `2026-03-01` and `2026-04-01` on a time axis, `"Tuesday"` and `"Thursday"` on a category axis, or `10` and `20` on a number axis. To can be the same as From, for one value.
    - Along Y, numbers on a Y axis, such as `95` and `105`. To must be greater than From.
  - **Axis**, along Y: the ID of a Y axis, for a chart with two. The default is the first.
  - A **label**, optional, at most 50 characters.
  - **Show the label on the chart**, on by default. Off, the label shows only on hover, with the note, so a busy chart, or a zone that's always there, stays clean.
  - A **note**, optional, at most 500 characters.
  - A **color**, optional. The default is gray, since color carries meaning in Glint and a highlight shouldn't look like a series. Any chart color works, including `"positive"` and `"negative"`, through `configColor` as every other color in a config does. A target zone in `"positive"` reads as "good to be here".
- Highlights only add to how the chart looks. They don't change its data, its totals, or what Analyze works out.

### How it looks

- A highlight is a band across the whole plot, behind the bars and lines and in front of the grid lines, so it never hides a value.
  - Along X, it's the full height of the plot, between its two X values.
  - Along Y, it's the full width of the plot, between its two values on its axis.
  - On a horizontal chart, the axes swap places, and so do the bands.
- **Along X, it covers whole values.** A band from March to April covers all of March's bar and all of April's, not from the middle of one to the middle of the other. On a line, it reaches halfway to the values on either side. A single day's highlight is as wide as that day.
- **Along Y, it's exact.** A zone from 95 to 105 starts and ends at those values.
- Its fill is the color, faint enough that bars and lines inside it keep their contrast. Its two edges are thin lines in the same color, so that two highlights side by side are told apart.
- **The label** sits inside the plot, in the chart's text color, never the band's color, so it reads on every color:
  - Along X, at the top of the band. On a horizontal chart, at its start.
  - Along Y, at the band's left end, at its top, so it doesn't cover the values at the right end, which are the latest on a time axis. On a horizontal chart, at its top.
  - A label wider than its band runs on past it, up to the next band or the plot's edge, and is cut short with an ellipsis there, so that one week's "Site down" still reads. A halo in the chart's background color keeps it readable over the values.
  - A zone too thin for its label has the label just above it.
  - A highlight whose label isn't shown on the chart has only its band.
- Highlights that overlap are all drawn, the later ones on top. Where a stretch and a zone cross, the two fills add up, so the crossing shows.
- In dark mode the fill and edges come from the dark theme's version of the color.
- **Zooming** moves and clips stretches along X with the values. A stretch wholly outside the values shown isn't drawn.
- **A Y axis makes room for its zones,** as it does for reference lines, so a target above every value still shows. When the axis has a fixed minimum or maximum, the zone is clipped to it instead.

### Hovering

- With the chart's tooltip on:
  - The tooltip for an X value inside a stretch starts with the stretch's color, label, and note, then the values as usual.
  - A value inside a zone has the zone's label after it, such as "Sales  $12,400 · Target". Zones aren't listed at the top, since every tooltip would repeat them. The notes of the zones the values are in come at the bottom.
- Pointing at a label, or at an empty part of a band, shows its label and note.
- On a touch screen, tapping does the same as pointing.
- With the tooltip off, pointing at a label, or at the band of a highlight whose label isn't shown, still shows its label and note.
- A highlight with neither a label nor a note adds nothing to the tooltip.

### Making one in the editor

Anyone who can edit the chart can add, change, and remove its highlights, in the chart editor. Viewers see them, but can't change them.

- **By dragging.** Above the chart's preview, a **Highlight** button switches the preview to marking. In marking mode:
  - The pointer is a crosshair, and the preview's tooltip and zoom pause, so a drag only marks.
  - The drag's direction says which way it marks: mostly sideways marks along X, and mostly up or down marks a zone along Y. On a horizontal chart, the other way round.
  - The band shades as it grows. Along X it snaps to whole values. Along Y it snaps to round numbers, a tenth of the axis's step between its labels, such as to 100 on an axis labeled every 1,000. On a chart with two Y axes, the zone is on the axis on the side the drag started.
  - Letting go opens a small box beside it with **From**, **To**, **Label**, **Show the label on the chart**, **Note**, and **Color**, already focused on the label. From and To can be adjusted there, such as to make a zone exactly 95 to 105. The box can also switch between X and Y, for a drag that went the wrong way.
  - **Add** saves it to the draft, and marking mode ends. **Cancel**, Escape, or a click outside adds nothing, and marking mode stays on for another try. Escape again, or the Highlight button, ends it.
  - A click without a drag marks the one X value under the pointer.
  - A chart has at most 20 highlights. At 20, the Highlight button says so instead.
- **By clicking one.** Outside marking mode, clicking a highlight in the preview opens the same box for it, with **Done** instead of Add, and **Remove** too. Where bands overlap, the click opens the one on top.
- The chart playground can mark highlights too, on its made-up data, since it's an editor that saves nothing.
- **In the form.** A **Highlights** section, beside **Reference lines**, lists each highlight with **Along**, **From**, **To**, **Axis** (along Y, on a chart with two), **Label**, **Show the label on the chart**, **Note**, and **Color**.
  - Along X, From and To offer the X values in the current result, and accept others typed in.
  - Along Y, From and To are numbers, in the axis's format.
  - **Add a highlight** adds one over the latest X value, ready to change.
  - The form is also the way to make one with the keyboard.
- Changes are part of the chart's draft, saved with **Save** and dropped with **Cancel**, as every other setting is.

### When the data changes

- A chart's data changes with new results, dashboard filters, and chart filters. Highlights keep their values.
- Part of a stretch outside the data is clipped. A stretch wholly outside isn't drawn, and its entry in the form says "Not in the current result". This isn't a chart warning: a filtered dashboard showing only last week shouldn't warn about a highlight in March.
- On a category axis, a stretch covers From, To, and whatever is shown between them, in the chart's order. If From or To isn't in the result, the stretch isn't drawn, and the form says which.
- A zone always shows, since its axis makes room for it, unless the axis's fixed minimum and maximum leave it out. Then the form says "Outside the axis's range".
- If a zone's Y axis is removed, the zone moves to the first axis, as a series does.

### Everywhere else

- Highlights show wherever the chart does: its own page, dashboards, shared charts, and screenshots.
- The chart's description for screen readers names them, such as "It highlights Spring promotion and Target." One without a label is "one part".
- They're in the chart's JSON and its published schema, so the JSON editor suggests them and AI apps can add them, such as "highlight the March promotion on this chart" or "shade the target from 95 to 105", with no new API.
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
  },
  {
    "along": "y",
    "axis": "orders",
    "from": 95,
    "to": 105,
    "label": "Target",
    "showLabel": false,
    "color": "positive"
  }
]
```

- `along` is `"x"` or `"y"`, and `"x"` when left out.
- `showLabel` is `true` when left out.
- Along X, `from` and `to` are strings or numbers, read as the X axis reads its values: dates on a time axis, the values themselves on a category axis, numbers on a number axis.
- Along Y, `from` and `to` are numbers, and `axis` is a Y axis's ID.
- The config's checks refuse:
  - a `to` before `from` on a time or number axis, and a `to` that isn't above `from` along Y
  - a number on a time axis, and anything but numbers along Y
  - `axis` along X, or an `axis` that no Y axis has
  - a zone with a value of zero or less on a log scale, as for reference lines
  - more than 20
- After changing the config, `make generate` updates the schema, and the form gets its fields, since a test fails for a setting without one.

### The website

- `highlights.ts` places each highlight on the resolved chart's data, or says why it can't.
- `compile.ts` draws each highlight as two ECharts custom series of its own: the band, behind the series, and its label, over them. No other file but `EChart.tsx` knows ECharts.
- A zone's series has points at both its values, so that its axis makes room for it, as for a reference line, and hiding another series doesn't hide it. A stretch's points stay within the data, so it never widens the X axis.
- Covering whole values along X means widening each end by half a step: half a bar's slot on a category axis, and half the time to the neighboring value on a time axis.
- The tooltip's text goes through the chart's tooltip code, in text nodes, never HTML.
- Marking mode is part of `ChartPreview`, wherever it's given a way to change the config: the chart editor and the chart playground. While marking, `EChart.tsx` lays a layer over the canvas that takes the pointer, so the tooltip and zoom pause. It reports where the pointer is in ECharts' terms, which `compile.ts` turns into an X value and a value on each Y axis.
- `marking.ts` reads a drag as a highlight both ways, along X and along Y, and finds the highlight on top under a click. It knows nothing of ECharts.
- Y snaps to a tenth of the step between the axis's labels, worked out from the axis's range as ECharts picks it: about a fifth of the range, rounded to 1, 2, 3, or 5 times a power of ten. On a log scale, it rounds to two figures.
- The box beside the chart is a popover with the same fields as the form's Highlights section.

### Search

- Search's query for charts reads the labels and notes from `config->'highlights'` into its `texts`, which are empty for charts today, as it reads a dashboard's text sections.

### Tests

- Chart tests compile each case:
  - along X: a time axis, categories, numbers, a single value, horizontal, clipped by zoom, outside the data, and overlapping
  - along Y: one axis and two, a log scale, an axis that makes room for a zone above every value, a fixed maximum that clips one, and horizontal
  - a stretch and a zone that cross
- Two new samples in `website/src/charts/samples/`: "Highlights", a line of monthly orders with a promotion and a target, and "Highlights on bars", weekly revenue with an outage and a goal whose label shows only on hover. The gallery, the tests, and their screenshots, light and dark, use them.
- `marking.test.ts` reads drags each way, on categories, time, two axes, horizontal charts, and a log scale, and finds the highlight under a click.
- An end-to-end journey: an editor drags across two months of a line chart and labels the highlight, then drags up the chart to mark a target zone and sets it to exact values. After saving and reloading, both bands show on the chart and on a dashboard, hovering the stretch shows its note, a value in the zone has the zone's label in the tooltip, clicking the stretch opens it, and search finds the chart by its label. A second checks that someone who can only view the chart sees the highlights but can't mark or open them.

## Acceptance Criteria

- [x] A series chart, bars or lines, shows up to 20 highlights, along X and Y, each with its label on it.
- [x] Along X, a highlight covers whole values. Along Y, it starts and ends at its values, and its axis makes room for it.
- [x] Hovering a highlight shows its label and note, and a value in a zone has the zone's label in the tooltip.
- [x] An editor marks a highlight by dragging across the preview, in either direction, or adds one in the form, and changes or removes it by clicking it.
- [x] Highlights are saved with the chart, and show on dashboards and shared charts.
- [x] Highlights outside the data or the axis aren't drawn, and the form says so.
- [x] Search finds a chart by a highlight's label.
- [x] Its screenshots are checked in light and dark mode.
- [x] Its main journey has an end-to-end test.

## Build Order

1. **Highlights in the config.** The field, its checks and form fields, drawing stretches and zones, the tooltip, the sample, and the screenshots.
2. **Marking by dragging.** The Highlight button, marking mode in both directions, the box, and clicking a highlight to change it. Search, and the end-to-end journey.

## Not in this pass

- **Highlights in documents.** A document could add highlights to a chart it shows without changing the chart, as an override. They'd use the same highlight object, so this pass keeps it self-contained. To be discussed separately.
- **Dates that move or repeat**, such as "the last 30 days" or "every December".
- **Other types of chart**, such as scatter and distribution charts, whose axes could take highlights the same way.
- **A highlight on one series only**, such as one line in a split chart. A highlight is the whole chart's.
- **Zones that change over time**, such as a target that rises each quarter. A zone is the same across the chart.

## Decisions

1. **Highlights belong to the chart.** They're part of its config, so everyone who sees the chart sees them, and only people who can edit it can change them. Marking up a chart without changing it waits for documents. (Confirmed.)
2. **Along X or Y.** A stretch of time, or a zone of values such as a target. (Confirmed, with Y added.)
3. **Gray by default,** so a highlight doesn't look like a series, with any chart color as a choice. (Confirmed.)
4. **The label on the band, the note on hover.** A short label reads at a glance; the note has room to explain without covering the chart. (Confirmed.)
5. **Highlights outside the data are hidden quietly,** on the chart, and named only in the form, since filters often leave them out on purpose. (Confirmed.)
6. **Search includes labels and notes,** so searching for "Black Friday" finds the chart that marks it. (Confirmed.)
7. **A Y axis makes room for its zones,** as for reference lines, so a target the values haven't reached yet still shows. A fixed minimum or maximum wins over it. (Confirmed.)
8. **Zones are named after values in the tooltip,** such as "· Target", instead of at its top, which every tooltip would repeat. (Confirmed.)
9. **Showing the label on the chart is a choice for each highlight,** on by default. Off, it shows only on hover. (Confirmed.)
