# Lines on Several Series

Status: Built

## Goal

Someone comparing two series can see the trend of each on one chart, and tell at a glance which line is about which. The two settings that are easiest to miss come first in the tab.

This extends [Simpler Analyze](20261225115311-simpler-analyze.md), which had lines on one series at a time, all of them gray.

## Requirements

### The tab

```
 (●━) Keep on the chart
      Shows these lines wherever the chart is, dashboards included.
 (●━) Leave out the last value
      Of every series. Such as today, while it isn’t over.

 Series
 There are also lines on Returns.
 [ Sales                              ▾ ]

 Lines
 Average  ····                    $7,158      (━●)
 Median                           $6,950      (●━)
 …
 Trend line  ⓘ  ····                          (━●)
```

- **Keep on the chart and Leave out the last value come first,** above the series, since both are for the whole chart. Leaving out the last value is about where the chart ends, so it goes for every series.
- **Each series has its own lines,** percentiles, and range. The menu chooses whose numbers the tab shows, and choosing another changes nothing on the chart. It says which other series have lines. Up to 20 can.

### How lines look

- **A line is in its series' color, a little lighter, and dotted.** That goes for the trend line, average, median, and percentiles. A color that would be lost on the page is lightened less.
- **Each kind of line can have its own color and style:** dotted, dashed, or solid. The sample of a line that's on, beside its name, opens them. A color that's chosen is used exactly, and can be `"positive"` or `"negative"`.
- **The range is in its series' color too,** very light. With ranges on two series, gray couldn't say whose is whose.
- **Over bars, a line has a thin edge** in the page's color, since the bars are nearly the same color.
- **With lines on several series, each label starts with the series' name.** Labels of all of them keep clear of each other, and hiding a series in the legend hides its lines.
- Charts that already keep lines get the new look.

## Config

`analysis` gets two new settings, and the version stays 1, so charts that already keep lines stay valid:

```ts
analysis?: {
  // ...as before, for one series
  leaveOutLast?: boolean;   // now for every series below too
  styles?: {                // new
    trend?: { color?: string; style?: 'solid' | 'dashed' | 'dotted' };
    average?: …; median?: …; percentiles?: …;
  };
  others?: {                // new: the same for more series
    series: number; group?: string; confidence?: 90 | 95 | 99;
    percentiles?: number[]; show: …; styles?: …;
  }[];
};
```

## Design

- The math still works on one series at a time, and is asked once for each that has lines. When it's asked about a series, it uses what the chart keeps for that one, so AI apps' `AnalyzeChart` agrees with the chart.
- An AI app's sandbox can't run the math, so `ShownChart.analysis` is now a list, with an answer for each series.
- The last series with lines draws the labels of all of them, since only then is every line's place known. Two series can be on different axes.

## Acceptance Criteria

- [x] Keep on the chart and Leave out the last value are the first two settings.
- [x] Two series can each have a trend line, and looking at another series changes nothing on the chart.
- [x] Lines are dotted and in a lighter shade of their series' color, in light and dark mode, and each kind can have its own color and style.
- [x] Labels say whose they are, and never cover each other.
- [x] Lines on several series show when the chart is opened again, on dashboards, and in AI apps.
- [x] Charts that already keep lines open without an error.
- [x] The browser and the server give exactly the same numbers.
- [x] Its main journey has an end-to-end test.

## Build Order

One step, on the branch `analyze-lines-per-series`. The screenshots of lines from Analyze change with it.
