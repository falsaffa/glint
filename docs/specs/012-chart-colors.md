# 012: Chart colors

Status: Built

## Goal

An organization's charts should look like its own. An admin chooses the organization's chart colors once, and every chart that doesn't set its own colors uses them.

Some colors also carry a meaning: profit or loss, above or below target. The organization chooses one color for good and one for bad, and charts use them the same way everywhere.

## Terms

- **Chart colors:** the colors that series, slices, and groups take in order. There are 8, unless an admin adds more. The first is also the color of funnels, treemaps without groups, single-color scatter plots, and shading.
- **Positive** and **negative:** the colors for good and bad values. They're set separately from the 8, so changing one doesn't change the other.
- **Glint's colors:** the built-in ones, listed in the [design system](../design-system/color.md#charts), used wherever the organization hasn't chosen.

## Requirements

### Settings

A new tab, **Settings › Charts**, for admins:

```
Chart colors
Used by every chart that doesn't set its own colors.

Light and dark mode
 (•) Same colors, adjusted by Glint     ( ) Choose each

 1 [■ #12355b]   2 [■ #7a2e5d]   3 [■ #00b894]   4 [■ #f2a600]
 5 [■ #ee7fac]   6 [■ #008a17]   7 [■ #0a9bc4]   8 [■ #ec4647]
[Add a color]

Positive [■ #008a17]    Negative [■ #ec4647]

⚠ Colors 1 and 2 look alike to some people with color blindness.

Preview                                    ( Light | Dark )
┌───────────┐ ┌───────────┐ ┌───────────┐ ┌──────────────┐
│   bars    │ │   lines   │ │    pie    │ │    matrix    │
└───────────┘ └───────────┘ └───────────┘ └──────────────┘

[Save]  [Discard]                       Use Glint's colors
```

- Each color is Glint's until an admin changes it, and can be set back on its own. An organization with 3 brand colors sets the first 3 and keeps Glint's for the rest.
- **Add a color** adds a ninth and later, up to 50, the most series a chart can have. Each starts as a color unlike the others. Glint has no color of its own for these, so they can't be left empty, only removed. Those after a removed one move up. With **Choose each**, both modes always have the same number.
- The preview uses made-up data, with as many series as there are colors, and changes as colors are chosen, before saving. It can show light and dark mode, whichever the admin is using.
- Nothing changes for anyone until **Save**. Other settings save at once, but a color is often tried several times, and this one changes every chart.
- **Use Glint's colors** sets every color back, in both modes. It also waits for Save.
- Leaving the page with unsaved colors asks first.
- Colors are entered as hex, such as `#12355b`, or picked. Transparency isn't allowed.

### Which charts change

| Chart | Uses the organization's colors |
|---|---|
| No colors set | Yes |
| **Custom** colors | No, it keeps its own |
| Some slices, stages, or split values have a color | Only for the others |
| A custom list shorter than its series | Only for the series past the end of the list, by position, as now |
| A funnel, shaded table, or matrix with no color | Yes, the first color |
| Uses positive or negative | Yes, always the current ones |

- Colors are applied when a chart is drawn. Saved charts aren't edited, so setting the colors back restores every chart exactly.
- People see new colors the next time they load Glint. The admin who saved sees them at once.
- Series past the last chart color are gray, with a warning. That's the ninth, unless an admin added colors.
- In the chart form, **Default** says "Your organization's colors" once any is set. **Custom** starts with a copy of the current colors, which then no longer follows the setting.
- The color picker's swatches and the chart type pictures use the organization's colors too.
- `/playground/charts` and `/playground/design` always use Glint's colors, since they're public and can't call the API.

### Light and dark mode

The admin chooses how the two modes get their colors:

| Choice | What happens |
|---|---|
| **Same colors, adjusted by Glint**, the default | Each color is chosen once, and Glint adjusts it for each mode where it needs to |
| **Choose each** | Light and dark each have their own chart colors, positive, and negative, used exactly as chosen |

- **How Glint adjusts:** a color is used as chosen wherever it's clear enough against the page. Otherwise it's darkened in light mode, or lightened in dark mode, keeping its hue, just until it is: 2:1 on a light page, and 3:1 on a dark one. A navy brand color, which would disappear in dark mode, is lightened there and exact in light mode.
- The preview shows the adjusted colors, and an adjusted color says so beside its field, such as "Lighter in dark mode".
- Colors that are still Glint's use its hand-picked light and dark versions, with either choice.
- Switching to **Choose each** starts dark mode with the adjusted colors, so nothing changes until the admin edits one. The fields then show one mode at a time, along with the preview.
- Switching back keeps the light colors and drops the dark ones. Like everything here, that waits for Save, so Discard brings them back.

### Warnings

Warnings appear while choosing, and never prevent saving. A brand's colors are the organization's decision.

| Problem | Test |
|---|---|
| Hard to see | Contrast with the page is under 2:1 in light mode, or 3:1 in dark. Only with **Choose each**, since Glint otherwise adjusts it |
| Two neighbors look alike | OKLab distance under 15 (×100) for typical sight |
| Two neighbors look alike to people with color blindness | Distance under 8, the design system's target, simulated for red and green color blindness |
| Positive and negative look alike | The same two distance tests |

- Both modes are tested, after any adjusting, and a warning says which mode it's about if it's only one.
- Neighbors are compared because they touch in stacks and pies.
- A pair is only tested if the admin chose at least one of the two, so an organization that changes nothing sees no warnings.
- For positive and negative, the warning suggests blue and orange, which nearly everyone can tell apart.

### Positive and negative

Glint's own are the green and red of its chart palette, slots 6 and 8 in the [design system](../design-system/color.md#charts):

| | Light | Dark |
|---|---|---|
| Positive | `#008a17` | `#0aac23` |
| Negative | `#ec4647` | `#eb6263` |

- **In dark mode, these two are hard to tell apart for people with green color blindness.** They're 4.7 apart, against a target of 8. In light mode they pass, at 8.3. The palette never needed them to be a pair, since slots 6 and 8 aren't neighbors. The rule below, never by color alone, is what keeps charts readable.
- A sixth or eighth series is drawn in the same green or red without meaning good or bad. That's the design system's rule already: a chart's own colors carry no meaning. A chart that uses both can set its series' colors.

**As a color anywhere.** Any color setting in a chart accepts `"positive"` or `"negative"` in place of a CSS color: a series, slice, stage, reference line, or table color rule. The color picker offers both by name, beside the swatches. The config stores the name, not the hex value, so the chart follows the setting.

**As a scale.** Shading in a matrix or a table column can be **One color**, as now, or **Positive and negative**:

- Values above a **middle**, 0 unless set, are shaded in the positive color, and values below it in the negative color. The middle itself isn't shaded.
- Both sides use the same scale: the value farthest from the middle, on either side, is the darkest. So +5 and −5 are equally strong, even if the largest value is +100.
- **Better when** is **Higher**, the default, or **Lower**, which swaps the two colors. Costs, churn, and response times are better when lower.
- It can't be combined with a shading color, which would have no meaning.
- Totals and empty cells aren't shaded, as now. In a table, a color rule that passes still wins.
- Charts never switch to this scale by themselves, even when values are negative. Glint can't know that below zero is bad.

**Never by color alone.** Every shaded cell already shows its number. When the middle isn't 0, the number's sign doesn't say which side it's on, so the chart also shows a small key, such as "Below 100" and "Above 100" beside their colors. Any later use must also show a number, label, or icon.

**As text,** in a color rule, the color is darkened or lightened just enough to reach 4.5:1 against what's behind it.

### Gauges

Glint has no gauge yet, and this spec doesn't add one. When it does, its ranges will use positive and negative by default, and **Better when** will have the same meaning. A gauge often needs a third, in-between color. That's decided with the gauge, since nothing uses it before then.

## Config

These are additions, so the version stays 1 and saved charts stay valid.

```ts
// Anywhere a color is accepted:
color?: string;                   // "#257de0", "teal", "positive", or "negative"

// matrix "shading" and table column "shade":
{
  scale?: 'one-color' | 'positive-negative';  // the default is one-color
  color?: string;                             // only with one-color
  middle?: number;                            // only with positive-negative; the default is 0
  better?: 'higher' | 'lower';                // only with positive-negative; the default is higher
}
```

The color format already accepts any word, so `"positive"` passes today's check but draws nothing. The schema's descriptions need to name both words, since editors and AI apps read them.

## Design

### Storage

A migration adds to the single-row `settings` table:

- `chart_colors_light`: the 8 or more colors in order, positive, and negative
- `chart_colors_dark`: the same, or null when Glint adjusts the light ones

Both are `jsonb`. An empty color means Glint's. Storing that, rather than a copy of the hex value, means later improvements to Glint's colors reach everyone who didn't choose their own. Adjusted colors aren't stored, only worked out when charts are drawn.

### API

| Method | Who | Does |
|---|---|---|
| `ChartService.GetChartColors` | Anyone signed in | Returns the light colors, and the dark ones if they're chosen separately. Empty where Glint's are used |
| `SettingsService.UpdateChartColors` | Admins | Replaces them all. Leaving out the dark colors means Glint adjusts the light ones |

- Reading is outside `SettingsService` because everyone's charts need it, and everything in that service is for admins.
- The server requires 8 to 50 chart colors, as many for dark mode as for light, and each value to be `#rrggbb`. Only the first 8, positive, and negative can be empty. It doesn't check contrast or likeness.
- Both are hidden from AI apps. Settings always are, and an AI app doesn't need the values: charts it makes use the organization's colors when it sets none, and it can write `"positive"`.

### Website

- Colors load along with the current user, before any page is shown, so charts never flash in the wrong colors. If only the colors fail to load, Glint's are used rather than blocking the app.
- `website/src/charts/theme.ts` gets a function that builds the light and dark `ChartTheme` from the organization's colors, adjusting them where needed. `ChartTheme` gains `positive` and `negative`.
- Charts and the form read the theme from a React context whose default is Glint's colors. The chart engine then needs neither the store nor the API, and the playground works without special handling. This replaces the direct uses of `chartThemes` in `Chart.tsx`, `TableChart.tsx`, and `form/`.
- One function in `theme.ts` turns a config color into a real one. Every config color goes through it, so the names never reach ECharts or CSS.
- The adjusting, and the measures of contrast and likeness, go in `colors.ts`, beside the color arithmetic there. The warnings are in `colorWarnings.ts`.

## Acceptance Criteria

- [x] An admin can set, preview, save, and reset the colors. Others can't change them, through the website or the API.
- [x] Charts without colors use the organization's, for every chart type, on dashboards and in the editor. Charts with custom colors look the same as before.
- [x] Setting only some colors leaves the rest as Glint's.
- [x] Setting the colors back restores every chart, and no saved chart was modified.
- [x] With **Same colors**, a navy is lightened in dark mode and exact in light mode, and a pale yellow is darkened in light mode and exact in dark mode.
- [x] With **Choose each**, both modes use exactly what was chosen. Switching to it changes nothing until a color is edited.
- [x] Each warning appears when it should, and an organization that changes nothing sees none.
- [x] `"positive"` and `"negative"` work in every color setting, and follow the organization's colors.
- [x] The positive and negative scale is even on both sides of the middle, and **Lower** swaps the colors.
- [x] The playgrounds make no API calls and show Glint's colors.
- [x] Checked in a real browser, in light and dark mode.

## Build order

Each step is its own branch, and is useful without the next.

1. **Organization colors:** storage, API, theme, both choices for light and dark mode, the Settings tab with its preview and warnings, and the chart form's text and swatches. The tab has only the 8 chart colors.
2. **Positive and negative:** the two settings, the names in configs, and the color picker's choices.
3. **The positive and negative scale:** for matrices and table columns, with form fields and a playground example.

Specs 002 and 007, and the design system's color page, describe the default colors and shading. They're updated in the step that changes them. The color page needs positive and negative added, and its statement that charts start with Glint's violet becomes the default rather than a rule.

## Later

- Gauges, and an in-between color for them.
- Naming a chart color in a config, such as "the organization's second color".
- Several palettes to choose from, or colors for each folder.
- Fixed colors for values across charts, such as "Europe is always blue".

## Decisions

- **Admins choose between one set of colors that Glint adjusts, and separate light and dark sets** (confirmed). Adjusting is the default, since most organizations have one set of brand colors.
- **Existing charts change as soon as the colors are saved** (confirmed). Applying them only to new charts would leave dashboards with two sets of colors.
- **Positive and negative are the design system's green and red by default** (confirmed). Blue and orange would be clearer to people with color blindness, but less familiar.
- **At least 8 colors, with Glint's filling the gaps.** With a list of any length, a brand with 3 colors would get gray from the fourth series on.
- **The positive and negative scale is chosen for each chart,** never turned on automatically.
