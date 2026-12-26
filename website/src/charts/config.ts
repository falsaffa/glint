import { z } from 'zod';

import { parseNumber, parseTime } from './format';

/*
 * The chart config: one JSON object that describes a chart completely.
 *
 * This is the only definition of the format. The TypeScript types and the JSON
 * Schema in schemas/ come from it. After changing it, run `make generate`.
 *
 * Objects are strict, so a misspelled field is an error. Text ends up on a
 * canvas or in text nodes, never in HTML.
 */

const text = z.string().max(200);
const columnName = z.string().min(1).describe('The name of a column in the query result.');
const id = z.string().min(1).max(50);

const color = z
  .string()
  .regex(/^(#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|(rgb|hsl)a?\([\d\s.,%/]+\)|[a-z]+)$/i, {
    error: 'Use a color such as "#257de0" or "teal".',
  })
  .describe(
    'A CSS color, such as "#257de0" or "teal". Or "positive" or "negative", the colors this organization has chosen for good and bad values.',
  );

/** Whether text is a color that a config can have. */
export const isConfigColor = (text: string) => color.safeParse(text).success;

const decimals = z.int().min(0).max(10).describe('How many digits to show after the decimal point.');
const compact = z.boolean().describe('Shorten large numbers, such as 12K.');

const numberFormat = z.strictObject({
  type: z.literal('number'),
  decimals: decimals.optional(),
  compact: compact.optional(),
  prefix: text.optional(),
  suffix: text.optional(),
});
const currencyFormat = z.strictObject({
  type: z.literal('currency'),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, { error: 'Use a three-letter currency code, such as "USD".' })
    .describe('A three-letter currency code, such as "USD".'),
  decimals: decimals.optional(),
  compact: compact.optional(),
});
const percentFormat = z
  .strictObject({ type: z.literal('percent'), decimals: decimals.optional() })
  .describe('Shows 0.25 as 25%.');
const dateFormat = z.strictObject({
  type: z.literal('date'),
  pattern: z.string().min(1).max(50).describe('A Day.js pattern, such as "MMM YYYY" or "[Q]Q YYYY".'),
});

const valueFormat = z.discriminatedUnion('type', [numberFormat, currencyFormat, percentFormat]);
const format = z.discriminatedUnion('type', [numberFormat, currencyFormat, percentFormat, dateFormat]);

const xAxis = z.strictObject({
  column: columnName,
  type: z
    .enum(['auto', 'category', 'time', 'number'])
    .optional()
    .describe('How to place values. The default, auto, uses time for dates in a chart without bars, and categories otherwise.'),
  label: text.optional(),
  sort: z
    .enum(['none', 'ascending', 'descending'])
    .optional()
    .describe("The default is the query's own order for categories, and ascending for time and numbers."),
  format: format.optional(),
  tickAngle: z.number().min(-90).max(90).optional().describe('Degrees to rotate the labels by.'),
});

const yAxis = z.strictObject({
  id: id.describe('Series use this to choose their axis.'),
  label: text.optional(),
  position: z.enum(['left', 'right']).optional(),
  scale: z.enum(['linear', 'log']).optional(),
  min: z.number().optional().describe('The default is zero, or lower if there are negative values. On a log scale, it fits the values.'),
  max: z.number().optional(),
  format: valueFormat.optional(),
  gridLines: z.boolean().optional(),
});

const series = z.strictObject({
  type: z.enum(['bar', 'line']),
  column: columnName,
  name: text.optional().describe("The default is the column's name."),
  axis: id.optional().describe('The ID of a Y axis. The default is the first one.'),
  splitBy: z
    .strictObject({
      column: columnName,
      names: z.record(z.string(), text).optional().describe('Names to show in place of values.'),
      colors: z.record(z.string(), color).optional().describe('Colors for particular values.'),
    })
    .optional()
    .describe('Draws one series for each distinct value in a column.'),
  color: color.optional(),
  stack: id.optional().describe('Series with the same value here are stacked.'),
  missing: z
    .enum(['gap', 'connect', 'zero'])
    .optional()
    .describe('How to draw missing values. The default is gap.'),
  labels: z
    .strictObject({
      show: z.boolean().optional().describe('Write the values next to the marks. The default is false.'),
      format: valueFormat
        .optional()
        .describe("How the series' values are written, in the tooltip too, even without labels. The default is its axis' format."),
    })
    .optional()
    .describe("The series' values, as they're written."),
  bar: z
    .strictObject({
      width: z.number().min(1).max(200).optional().describe('In pixels.'),
      radius: z.number().min(0).max(50).optional().describe('How round the ends are, in pixels.'),
    })
    .optional(),
  line: z
    .strictObject({
      curve: z.enum(['straight', 'smooth', 'step']).optional(),
      width: z.number().min(0.5).max(20).optional().describe('In pixels.'),
      style: z.enum(['solid', 'dashed', 'dotted']).optional(),
      points: z.boolean().optional().describe('Draw a dot for each value.'),
      area: z.boolean().optional().describe('Fill the space below the line.'),
    })
    .optional(),
});

/** Where a highlight starts or ends: an X value, such as a date or a category, or a number on a Y axis. */
const highlightValue = z.union([z.string().min(1).max(100), z.number()]);

/** A band that marks part of a series chart, such as the months of a promotion or a target zone. */
const highlight = z.strictObject({
  along: z
    .enum(['x', 'y'])
    .optional()
    .describe('X marks a stretch, such as two months. Y marks a zone of values, such as a target. The default is x.'),
  axis: id.optional().describe('Along Y, the ID of a Y axis. The default is the first one.'),
  from: highlightValue.describe(
    'Where it starts. Along X, a value of the X column: a date such as "2026-03-01", a category, or a number. Along Y, a number.',
  ),
  to: highlightValue.describe('Where it ends, as for "from". Along X it can be the same as "from", to mark one value.'),
  label: z.string().max(50).optional().describe('A few words drawn on it, such as "Spring promotion".'),
  showLabel: z.boolean().optional().describe('Draw the label on the chart. Otherwise it shows only on hover. The default is true.'),
  note: z.string().max(500).optional().describe('A longer explanation, shown on hover.'),
  color: color.optional().describe('The default is gray.'),
});

/** The most series that can have lines from Analyze at once. */
export const mostAnalyzed = 20;

/** How a line from Analyze looks. */
const analysisLine = z
  .strictObject({
    color: color.optional().describe('The default is the color of its series, a little lighter.'),
    style: z.enum(['solid', 'dashed', 'dotted']).optional().describe('The default is dotted.'),
  })
  .optional();

/** What Glint draws from the values of one series. */
const analyzedSeries = {
  series: z.int().min(0).max(49).describe('Which of "series" it is about, counted from 0. It can\'t be a stacked one.'),
  group: z.string().optional().describe('For a split series, the value it is about. The default is the first.'),
  confidence: z
    .literal([90, 95, 99])
    .optional()
    .describe('About how much of the values the range holds, in percent. The default is 95.'),
  percentiles: z
    .array(z.number().min(0.1).max(99.9))
    .min(1)
    .max(10)
    .optional()
    .describe('Lines at percentiles, such as [25, 75]. The default is none.'),
  show: z
    .array(z.enum(['range', 'outside', 'trend', 'average', 'median']))
    .max(5)
    .describe('The range that most values are in, as a band around the trend line, rings around the values outside it, a straight trend line, and lines at the average and median.'),
  styles: z
    .strictObject({ trend: analysisLine, average: analysisLine, median: analysisLine, percentiles: analysisLine })
    .optional()
    .describe('How the lines look, where they differ from the default.'),
};

/** Settings that every type of chart has. */
const common = {
  version: z.literal(1),
  title: z
    .strictObject({
      text,
      subtitle: text.optional(),
      align: z.enum(['left', 'center', 'right']).optional(),
    })
    .optional(),
};

/** For charts whose colors stand for something that a legend can name. */
const legend = z
  .strictObject({
    show: z.boolean().optional().describe('The default is to show it when it tells things apart.'),
    position: z.enum(['top', 'bottom', 'left', 'right']).optional(),
  })
  .optional();

/** Bars, lines, or both, along an X axis. */
const seriesChart = z
  .strictObject({
    ...common,
    legend,
    type: z.literal('series'),
    x: xAxis,
    y: z.array(yAxis).min(1).max(2).optional().describe('One or two Y axes. The default is one on the left.'),
    series: z.array(series).min(1).max(50),
    orientation: z
      .enum(['vertical', 'horizontal'])
      .optional()
      .describe('Horizontal bars run from left to right.'),
    tooltip: z
      .strictObject({
        show: z.boolean().optional(),
        shared: z.boolean().optional().describe('List every series at the same X. The default is true.'),
      })
      .optional(),
    zoom: z.boolean().optional().describe('Allow zooming along X by dragging and scrolling.'),
    colors: z.array(color).min(1).max(50).optional().describe('Colors for the series, in order.'),
    referenceLines: z
      .array(
        z.strictObject({
          axis: id.optional().describe('The ID of a Y axis. The default is the first one.'),
          value: z.number(),
          label: text.optional(),
          color: color.optional(),
        }),
      )
      .max(20)
      .optional()
      .describe('Lines at fixed values, such as a target.'),
    highlights: z
      .array(highlight)
      .max(20)
      .optional()
      .describe('Bands that mark part of the chart, such as the months of a promotion along X, or a target zone along Y.'),
    analysis: z
      .strictObject({
        ...analyzedSeries,
        leaveOutLast: z
          .boolean()
          .optional()
          .describe("Leave the last value of each series out of the numbers, such as for a day that isn't over. The default is false."),
        others: z
          .array(z.strictObject(analyzedSeries))
          .max(mostAnalyzed - 1)
          .optional()
          .describe('The same for more series, such as a second trend line. Each series, or group of a split one, can be here once.'),
        missingDates: z
          .enum(['skip', 'zero'])
          .optional()
          .describe('No longer does anything. Charts from before may have it.'),
      })
      .optional()
      .describe('Lines that Glint works out from the values of bars and lines. Glint updates them with each new result.'),
  })
  .superRefine((config, context) => {
    const problem = (path: (string | number)[], message: string) =>
      context.addIssue({ code: 'custom', path, message });

    const axes = config.y ?? [];
    const axisIds = axes.map((axis) => axis.id);
    axes.forEach((axis, i) => {
      if (axisIds.indexOf(axis.id) !== i) {
        problem(['y', i, 'id'], `Another axis already has the ID "${axis.id}".`);
      }
      if (axis.min !== undefined && axis.max !== undefined && axis.min >= axis.max) {
        problem(['y', i, 'max'], 'The maximum must be greater than the minimum.');
      }
      if (axis.scale === 'log' && axis.min !== undefined && axis.min <= 0) {
        problem(['y', i, 'min'], 'A log scale must start above zero.');
      }
    });
    const checkAxis = (axis: string | undefined, path: (string | number)[]) => {
      if (axis !== undefined && !axisIds.includes(axis)) {
        const known = axisIds.length > 0 ? `Choose from: ${axisIds.join(', ')}.` : 'Add it under "y" first.';
        problem(path, `There is no Y axis with the ID "${axis}". ${known}`);
      }
    };
    const axisOf = (axis: string | undefined) => axes.find((a) => a.id === axis) ?? axes[0];

    const stacks = new Map<string, (typeof config.series)[number]>();
    config.series.forEach((item, i) => {
      checkAxis(item.axis, ['series', i, 'axis']);
      const other = item.type === 'bar' ? 'line' : 'bar';
      if (item[other]) {
        problem(['series', i, other], `These settings only apply to a ${other} series, and this is a ${item.type}.`);
      }
      if (item.color && item.splitBy) {
        problem(['series', i, 'color'], 'A split series needs several colors. Use "splitBy.colors" or the chart\'s "colors".');
      }
      if (item.stack === undefined) {
        return;
      }
      if (axisOf(item.axis)?.scale === 'log') {
        problem(['series', i, 'stack'], "Stacks don't work on a log scale, because the lengths can't be added up.");
      }
      const first = stacks.get(item.stack);
      if (!first) {
        stacks.set(item.stack, item);
      } else if (first.type !== item.type || axisOf(first.axis) !== axisOf(item.axis)) {
        problem(['series', i, 'stack'], 'Series in one stack must have the same type and axis.');
      }
    });
    const { analysis } = config;
    [analysis, ...(analysis?.others ?? [])].forEach((lines, place, all) => {
      if (!lines) {
        return;
      }
      const { series: index, group, percentiles } = lines;
      const at = (...field: (string | number)[]) => ['analysis', ...(place === 0 ? [] : ['others', place - 1]), ...field];
      const item = config.series[index];
      if (!item) {
        problem(at('series'), `There is no series ${index}. The first is 0.`);
      } else if (group !== undefined && !item.splitBy) {
        problem(at('group'), 'Only a split series has groups.');
      }
      const before = all.slice(0, place).filter((other) => other?.series === index);
      if (before.some((other) => other?.group === group)) {
        problem(at('series'), 'This series already has its lines above.');
      } else if (before.length > 0 && [lines, ...before].some((other) => other?.group === undefined)) {
        problem(at('group'), 'With lines on several groups of a series, each has to name its group.');
      }
      percentiles?.forEach((percent, i) => {
        if (percentiles.indexOf(percent) !== i) {
          problem(at('percentiles', i), `${percent} is already in the list.`);
        }
      });
    });
    config.referenceLines?.forEach((line, i) => {
      checkAxis(line.axis, ['referenceLines', i, 'axis']);
      if (axisOf(line.axis)?.scale === 'log' && line.value <= 0) {
        problem(['referenceLines', i, 'value'], "A log scale can't show zero or negative values.");
      }
    });
    config.highlights?.forEach((item, i) => {
      const at = (field: string) => ['highlights', i, field];
      if (item.along !== 'y') {
        if (item.axis !== undefined) {
          problem(at('axis'), 'Only a highlight along Y has an axis. Along X, it covers the whole height.');
        }
        // An automatic axis with bars has categories.
        const type = (config.x.type ?? 'auto') === 'auto' && config.series.some((s) => s.type === 'bar') ? 'category' : config.x.type;
        checkHighlightX(type, item.from, item.to, (field, message) => problem(at(field), message));
        return;
      }
      checkAxis(item.axis, at('axis'));
      for (const field of ['from', 'to'] as const) {
        if (typeof item[field] !== 'number') {
          problem(at(field), 'Along Y, this is a number on the axis.');
        }
      }
      if (typeof item.from === 'number' && typeof item.to === 'number') {
        if (item.to <= item.from) {
          problem(at('to'), 'This must be greater than "from".');
        }
        if (axisOf(item.axis)?.scale === 'log' && item.from <= 0) {
          problem(at('from'), "A log scale can't show zero or negative values.");
        }
      }
    });
  });

/**
 * Checks a highlight's ends along X, as far as the X axis's type allows before
 * there's data: an automatic axis can be dates or categories.
 */
function checkHighlightX(
  type: 'auto' | 'category' | 'time' | 'number' | undefined,
  from: string | number,
  to: string | number,
  problem: (field: 'from' | 'to', message: string) => void,
) {
  if (type === 'time') {
    for (const [field, value] of [['from', from], ['to', to]] as const) {
      if (typeof value === 'number' || parseTime(value) === null) {
        problem(field, 'On a time axis, this is a date, such as "2026-03-01".');
      }
    }
  }
  if (type === 'number') {
    for (const [field, value] of [['from', from], ['to', to]] as const) {
      if (typeof value === 'string' && parseNumber(value) === null) {
        problem(field, 'On a number axis, this is a number.');
      }
    }
  }
  if (type === 'category') {
    return;
  }
  // Both dates, or both numbers on a number axis, so that they can be compared.
  const read = (value: string | number) =>
    type === 'number'
      ? typeof value === 'number' ? value : parseNumber(value)
      : typeof value === 'string' ? parseTime(value) : null;
  const [start, end] = [read(from), read(to)];
  if (start !== null && end !== null && end < start) {
    problem('to', 'This comes before "from".');
  }
}

/** Shares of a whole: one slice for each row. */
const pieChart = z.strictObject({
  ...common,
  legend,
  type: z.literal('pie'),
  slices: z
    .strictObject({
      column: columnName.describe('The column that names the slices.'),
      names: z.record(z.string(), text).optional().describe('Names to show in place of values.'),
      colors: z.record(z.string(), color).optional().describe('Colors for particular slices.'),
    })
    .describe('One slice for each row.'),
  value: z
    .strictObject({ column: columnName.describe('The column with the size of each slice.'), format: valueFormat.optional() })
    .describe('How big each slice is.'),
  sort: z
    .enum(['none', 'ascending', 'descending'])
    .optional()
    .describe("The order of the slices, clockwise from the top. The default is the query's own order."),
  donut: z.boolean().optional().describe('Leave a hole in the middle.'),
  labels: z
    .strictObject({
      show: z.boolean().optional().describe('The default is true.'),
      content: z
        .enum(['name', 'value', 'percent', 'name-value', 'name-percent'])
        .optional()
        .describe('The default is name-percent.'),
    })
    .optional()
    .describe('Text next to each slice.'),
  tooltip: z.strictObject({ show: z.boolean().optional() }).optional(),
  colors: z.array(color).min(1).max(50).optional().describe('Colors for the slices, in order.'),
});

/** Shares of a whole as tiles, each as large as its value: one for each row. */
const treemapChart = z
  .strictObject({
    ...common,
    legend,
    type: z.literal('treemap'),
    tiles: z
      .strictObject({
        column: columnName.describe('The column that names the tiles.'),
        names: z.record(z.string(), text).optional().describe('Names to show in place of values.'),
      })
      .describe('One tile for each row, the largest first.'),
    value: z
      .strictObject({ column: columnName.describe('The column with the size of each tile.'), format: valueFormat.optional() })
      .describe("Each tile's area follows this column."),
    groupBy: z
      .strictObject({
        column: columnName,
        names: z.record(z.string(), text).optional().describe('Names to show in place of values.'),
        colors: z.record(z.string(), color).optional().describe('Colors for particular groups.'),
      })
      .optional()
      .describe('Puts tiles with the same value in a column side by side, in one color.'),
    labels: z
      .strictObject({
        show: z.boolean().optional().describe('The default is true.'),
        content: z.enum(['name', 'name-value', 'name-percent']).optional().describe('The default is name-value.'),
      })
      .optional()
      .describe('Text on each tile that has room for it.'),
    color: color.optional().describe('The color of every tile, unless they are grouped. The default is the first chart color.'),
    tooltip: z.strictObject({ show: z.boolean().optional() }).optional(),
    colors: z.array(color).min(1).max(50).optional().describe('Colors for the groups, in order, the largest group first.'),
  })
  .superRefine((config, context) => {
    const problem = (path: string[], message: string) => context.addIssue({ code: 'custom', path, message });
    if (config.groupBy) {
      if (config.color) {
        problem(['color'], 'Groups need several colors. Use "groupBy.colors" or the chart\'s "colors".');
      }
      return;
    }
    if (config.colors) {
      problem(['colors'], '"colors" are for groups. Add "groupBy", or use "color" for every tile.');
    }
    if (config.legend) {
      problem(['legend'], 'The legend names the groups, so it needs "groupBy".');
    }
  });

/** One measured axis of a scatter plot. */
const scatterAxis = <F extends z.ZodType>(format: F) =>
  z.strictObject({
    column: columnName,
    label: text.optional(),
    scale: z.enum(['linear', 'log']).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    format: format.optional(),
    gridLines: z.boolean().optional(),
  });

/** One point for each row, placed by two numbers. */
const scatterChart = z
  .strictObject({
    ...common,
    legend,
    type: z.literal('scatter'),
    x: scatterAxis(format).describe('Numbers, or dates and times.'),
    y: scatterAxis(valueFormat).describe('Numbers.'),
    size: z
      .strictObject({ column: columnName, label: text.optional(), format: valueFormat.optional() })
      .optional()
      .describe("Each point's area follows this column."),
    colorBy: z
      .strictObject({
        column: columnName,
        names: z.record(z.string(), text).optional().describe('Names to show in place of values.'),
        colors: z.record(z.string(), color).optional().describe('Colors for particular values.'),
      })
      .optional()
      .describe('Gives each distinct value in a column its own color.'),
    pointName: columnName.optional().describe('A column that names each point, shown first in the tooltip.'),
    color: color.optional().describe('The color of every point, unless they are colored by a column.'),
    tooltip: z.strictObject({ show: z.boolean().optional() }).optional(),
    colors: z.array(color).min(1).max(50).optional().describe('Colors for the groups, in order.'),
  })
  .superRefine((config, context) => {
    const problem = (path: (string | number)[], message: string) => context.addIssue({ code: 'custom', path, message });
    for (const name of ['x', 'y'] as const) {
      const axis = config[name];
      if (axis.min !== undefined && axis.max !== undefined && axis.min >= axis.max) {
        problem([name, 'max'], 'The maximum must be greater than the minimum.');
      }
      if (axis.scale === 'log' && axis.min !== undefined && axis.min <= 0) {
        problem([name, 'min'], 'A log scale must start above zero.');
      }
    }
    if (config.color && config.colorBy) {
      problem(
        ['color'],
        'Points colored by a column need several colors. Use "colorBy.colors" or the chart\'s "colors".',
      );
    }
  });

/** Steps that things go through, each as wide as how many reached it. */
const funnelChart = z.strictObject({
  ...common,
  type: z.literal('funnel'),
  stages: z
    .strictObject({
      column: columnName.describe('The column that names the stages.'),
      names: z.record(z.string(), text).optional().describe('Names to show in place of values.'),
      colors: z.record(z.string(), color).optional().describe('Colors for particular stages.'),
    })
    .describe('One stage for each row, from the top.'),
  value: z
    .strictObject({ column: columnName.describe('How many reached each stage.'), format: valueFormat.optional() })
    .describe('How wide each stage is.'),
  sort: z
    .enum(['none', 'descending', 'ascending'])
    .optional()
    .describe("The order of the stages, from the top. The default is the query's own order."),
  labels: z
    .strictObject({
      show: z.boolean().optional().describe('The default is true.'),
      percent: z
        .enum(['first', 'previous', 'none'])
        .optional()
        .describe('Adds the percentage of the first stage, or of the stage before. The default is first.'),
    })
    .optional()
    .describe("Each stage's value, beside it."),
  color: color.optional().describe('The color of every stage. The default is the first chart color.'),
  tooltip: z.strictObject({ show: z.boolean().optional() }).optional(),
});

/** One value, large, with what it's compared with. See docs/specs/20261224083031-number-chart.md. */
const numberChart = z
  .strictObject({
    ...common,
    type: z.literal('number'),
    value: z
      .strictObject({
        column: columnName.describe('The column with the number. It shows the first row, or the latest with "over".'),
        label: text.optional().describe('Shown above the number, such as "Revenue".'),
        format: valueFormat.optional(),
      })
      .describe('The one number the chart is about.'),
    over: z
      .strictObject({
        column: columnName.describe('Such as a month. Times and numbers are put in order, and text keeps the query\'s order.'),
      })
      .optional()
      .describe('Puts the rows in order. The latest row has the number, and the one before it can be compared with.'),
    compare: z
      .strictObject({
        with: z
          .enum(['previous', 'column'])
          .describe('The row before the latest, which needs "over", or another number in the same row, such as a target.'),
        column: columnName.optional().describe('With "column", the column to compare with.'),
        label: text
          .optional()
          .describe('Such as "last month". The default is the previous row\'s place, or the column\'s name.'),
        show: z
          .enum(['percent', 'difference', 'both'])
          .optional()
          .describe('How the change is written. The default is percent.'),
        good: z
          .enum(['up', 'down', 'neither'])
          .optional()
          .describe(
            'Which way is good: the arrow is in the positive color that way, and the negative color the other. The default is up. With neither, it\'s in the text color.',
          ),
      })
      .optional()
      .describe('Another number below the value, and how far apart the two are.'),
    history: z
      .strictObject({
        last: z
          .int()
          .min(2)
          .max(1000)
          .optional()
          .describe('How many of the latest values it shows, the latest included. The default is all of them.'),
        color: color.optional().describe("The line's color. The default is the first chart color."),
      })
      .optional()
      .describe('A small line of the values up to the latest, below the number. It needs "over". An empty object shows it.'),
  })
  .superRefine((config, context) => {
    const problem = (path: string[], message: string) => context.addIssue({ code: 'custom', path, message });
    const { compare } = config;
    if (compare?.with === 'previous' && !config.over) {
      problem(['compare', 'with'], 'Comparing with the previous value needs "over", to say which row comes before.');
    }
    if (compare?.with === 'column' && !compare.column) {
      problem(['compare', 'column'], 'Say which column to compare with.');
    }
    if (compare?.with === 'column' && compare.column === config.value.column) {
      problem(['compare', 'column'], 'This is the column with the number. Choose another one to compare with.');
    }
    if (compare?.with === 'previous' && compare.column) {
      problem(['compare', 'column'], 'Only a comparison with another column has a column.');
    }
    if (config.history && !config.over) {
      problem(['history'], 'A history needs "over", to put the values in order.');
    }
  });

/** How a set of values spreads out. See docs/specs/20261223142214-distribution-chart.md. */
const distributionChart = z
  .strictObject({
    ...common,
    type: z.literal('distribution'),
    values: z
      .strictObject({
        column: columnName.describe('The column that holds the values: numbers, or text such as a size.'),
        label: text.optional().describe('A title for the X axis.'),
        format: valueFormat.optional(),
      })
      .describe('The values. Glint counts them, so the query can return one row for each thing, such as an order.'),
    counts: z
      .strictObject({ column: columnName.describe('A column of whole numbers.') })
      .optional()
      .describe('How many have each value, when the query has already counted them. By default each row counts as one.'),
    bins: z
      .strictObject({
        by: z
          .enum(['auto', 'value', 'width', 'count'])
          .optional()
          .describe(
            'What gets a bar: each value, or a range of values of a chosen width, or about a chosen number of ranges. The default is auto, which picks what reads well.',
          ),
        width: z.number().positive().optional().describe('How much each bin spans, with by "width".'),
        count: z.int().min(1).max(200).optional().describe('About how many bins to make, with by "count". Their width is rounded.'),
        from: z
          .number()
          .optional()
          .describe('Where the first bin starts. Lower values share one bar before it. By default only far-off values do.'),
        to: z
          .number()
          .optional()
          .describe('Where the last bin ends. Values from there up share one bar after it. By default only far-off values do.'),
      })
      .optional()
      .describe('How values are grouped into bars. Only for numbers.'),
    markers: z
      .strictObject({
        median: z.boolean().optional().describe('A line at the middle value. The default is false.'),
        percentiles: z
          .array(z.number().min(0.1).max(99.9))
          .min(1)
          .max(10)
          .optional()
          .describe('Lines at percentiles, such as [25, 75, 90]. The default is none.'),
        average: z.boolean().optional().describe('A line at the average. The default is false.'),
      })
      .optional()
      .describe('Lines to compare the bars with. Only for numbers, and there are none by default.'),
    measure: z
      .enum(['share', 'count'])
      .optional()
      .describe("What a bar's height shows: its share of all values, or how many it holds. The default is share."),
    sort: z
      .enum(['none', 'descending'])
      .optional()
      .describe("The order of the bars, only for text. The default is the query's own order."),
    labels: z
      .strictObject({ show: z.boolean().optional().describe('The default is false.') })
      .optional()
      .describe("Each bar's share or count, above it."),
    color: color.optional().describe('The color of the bars. The default is the first chart color.'),
    tooltip: z.strictObject({ show: z.boolean().optional() }).optional(),
  })
  .superRefine(({ bins, markers }, ctx) => {
    for (const setting of ['width', 'count'] as const) {
      if (bins?.[setting] !== undefined && bins.by !== setting) {
        ctx.addIssue({
          code: 'custom',
          path: ['bins', setting],
          message: `This only works when "by" is "${setting}".`,
        });
      }
    }
    if (bins?.from !== undefined && bins.to !== undefined && bins.from >= bins.to) {
      ctx.addIssue({ code: 'custom', path: ['bins', 'to'], message: 'The last bin must end after the first one starts.' });
    }
    const seen = new Set<number>();
    markers?.percentiles?.forEach((percent, i) => {
      if (seen.has(percent)) {
        ctx.addIssue({ code: 'custom', path: ['markers', 'percentiles', i], message: `${percent} is already in the list.` });
      }
      seen.add(percent);
    });
  });

/** What an A/B test can try to show, and which of those need a margin. */
export const marginTests = ['higher-by', 'lower-by', 'not-lower', 'not-higher', 'same'] as const;
export const abTestKinds = ['different', 'higher', 'lower', ...marginTests] as const;

/** Whether a kind of test compares with a margin, so it needs one. */
export const needsMargin = (show: string | undefined) => (marginTests as readonly string[]).includes(show ?? '');
/** Whether users needed can start from a difference. The others assume there's none. */
export const canDetect = (show: string | undefined) => !['not-lower', 'not-higher', 'same'].includes(show ?? '');

/** Whether groups in a test really differ. See docs/specs/20261223153826-ab-test-chart.md. */
const abTestChart = z
  .strictObject({
    ...common,
    type: z.literal('ab-test'),
    groups: z
      .strictObject({
        column: columnName.describe('The column that names the groups. Each group has one row.'),
        control: z
          .string()
          .optional()
          .describe(
            'The group to compare the others with. The default is one named "control", "baseline", "original", or "A", or else the first row.',
          ),
        names: z.record(z.string(), text).optional().describe('Names to show in place of values.'),
        colors: z
          .record(z.string(), color)
          .optional()
          .describe('Colors for particular groups. By default control is gray, and the others take the chart colors.'),
      })
      .describe('The groups of the test: control, and up to 8 variants.'),
    steps: z
      .array(
        z.strictObject({
          column: columnName.describe('How many people in each group reached this step, counting each person once.'),
          label: text.optional().describe("The default is the column's name."),
        }),
      )
      .min(2, { error: 'An A/B test needs two steps: everyone in each group, and how many converted.' })
      .max(10)
      .describe('What people did, in order. The first step is everyone in the group.'),
    goal: columnName.optional().describe("The column of the step that's tested. The default is the last step."),
    layout: z
      .enum(['steps', 'funnels', 'numbers'])
      .optional()
      .describe(
        'Groups side by side at each step, or a funnel for each group, or only the rates and results. The default is steps.',
      ),
    test: z
      .strictObject({
        show: z
          .enum(abTestKinds)
          .optional()
          .describe(
            'What to show about each variant: that its rate is different from control (two-sided), higher, lower, higher or lower by at least a margin, not lower or not higher by more than a margin (non-inferiority), or the same within a margin (equivalence). The default is different.',
          ),
        margin: z
          .number()
          .positive()
          .max(100)
          .optional()
          .describe('In percentage points, so 1 is from 10% to 11%. Only for higher-by, lower-by, not-lower, not-higher, and same, which need it.'),
        confidence: z.number().min(80).max(99.9).optional().describe('A percentage. The default is 95.'),
        detect: z
          .number()
          .positive()
          .max(100)
          .optional()
          .describe(
            'The smallest difference that matters, in percentage points, which the users needed are for. The default is the difference so far.',
          ),
        power: z
          .literal([80, 90])
          .optional()
          .describe('The chance of detecting that difference with the users needed, as a percentage. The default is 80.'),
        correct: z
          .boolean()
          .optional()
          .describe(
            'Asks for more evidence when there are several variants, since each is another chance of a false alarm. The default is true.',
          ),
      })
      .optional()
      .describe('How each variant is compared with control.'),
    tooltip: z.strictObject({ show: z.boolean().optional() }).optional(),
  })
  .superRefine(({ steps, goal, test }, ctx) => {
    const problem = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const columns = steps.map(({ column }) => column);
    columns.forEach((column, i) => {
      if (columns.indexOf(column) < i) {
        problem(['steps', i, 'column'], `"${column}" is already a step.`);
      }
    });
    if (goal !== undefined && !columns.slice(1).includes(goal)) {
      problem(['goal'], 'The goal must be one of the steps after the first.');
    }
    if (needsMargin(test?.show) && test?.margin === undefined) {
      problem(['test', 'margin'], 'This kind of test needs a margin, in points.');
    }
    if (!needsMargin(test?.show) && test?.margin !== undefined) {
      problem(['test', 'margin'], 'A margin only works when "show" is "higher-by", "lower-by", "not-lower", "not-higher", or "same".');
    }
    if (!canDetect(test?.show) && test?.detect !== undefined) {
      problem(['test', 'detect'], `"${test?.show}" works out the users needed as if there's no difference, so remove "detect".`);
    }
  });

/** Tests that compare the text as Postgres printed it. */
export const textTests = ['is', 'is-not', 'contains', 'is-empty', 'is-not-empty'] as const;
/** Tests that compare numbers, so "greater than 9" is true of 10. */
export const numberTests = [
  'equals',
  'not-equals',
  'greater-than',
  'at-least',
  'less-than',
  'at-most',
  'between',
] as const;

/** Colors a cell, or its row, when its value passes a test. */
const colorRule = z.strictObject({
  column: columnName.describe('The column whose value is tested.'),
  test: z.enum([...textTests, ...numberTests]),
  value: text.optional().describe('The text to compare with, for "is", "is-not", and "contains".'),
  number: z.number().optional().describe('The number to compare with, for the number tests.'),
  to: z.number().optional().describe('The top of the range, for "between", which includes both ends.'),
  background: color.optional(),
  textColor: color.optional().describe('The default is black or white, whichever is easier to read on the background.'),
  scope: z
    .enum(['cell', 'row'])
    .optional()
    .describe('Color only the tested cell, or its whole row. The default is cell.'),
});

/** How cells are shaded by their values, in a matrix or a table's column. */
const shadeSettings = {
  scale: z
    .enum(['one-color', 'positive-negative'])
    .optional()
    .describe(
      'One color from light to dark, or the positive color above a middle and the negative color below it, darker further away. The default is one-color.',
    ),
  color: color.optional().describe('For one-color. The default is the first chart color.'),
  middle: z.number().optional().describe('For positive-negative: the value that is neither good nor bad. The default is 0.'),
  better: z
    .enum(['higher', 'lower'])
    .optional()
    .describe('For positive-negative: which values are good. Use lower for costs, for example. The default is higher.'),
};

type Shade = { scale?: string; color?: string; middle?: number; better?: string };

/** Settings of the other scale would do nothing, so they're mistakes. */
function checkShade(shade: Shade | undefined, path: (string | number)[], context: z.RefinementCtx) {
  const problem = (field: string, message: string) => context.addIssue({ code: 'custom', path: [...path, field], message });
  if (shade?.scale === 'positive-negative') {
    if (shade.color !== undefined) {
      problem('color', 'The positive and negative scale has its own colors. Remove "color", or use the one-color scale.');
    }
    return;
  }
  for (const field of ['middle', 'better'] as const) {
    if (shade?.[field] !== undefined) {
      problem(field, `"${field}" only works with the scale "positive-negative".`);
    }
  }
}

const tableColumn = z.strictObject({
  column: columnName,
  heading: text.optional().describe("The default is the column's name."),
  format: format.optional(),
  align: z
    .enum(['left', 'center', 'right'])
    .optional()
    .describe('The default is right for numbers, and left for everything else.'),
  width: z.int().min(40).max(1000).optional().describe('In pixels. The default is to fit the contents.'),
  shade: z
    .strictObject(shadeSettings)
    .optional()
    .describe('Shades number cells by value: by default from light, for the smallest, to dark, for the largest.'),
});

/** The query's rows as a table, with formats and colors. */
const tableChart = z
  .strictObject({
    ...common,
    type: z.literal('table'),
    columns: z
      .array(tableColumn)
      .min(1)
      .max(200)
      .optional()
      .describe('The columns to show, in order. The default is every column, as the query returns them.'),
    colorRules: z
      .array(colorRule)
      .max(50)
      .optional()
      .describe('Tried from the top: the first that passes colors the cell or row.'),
    sort: z
      .strictObject({
        column: columnName,
        direction: z.enum(['ascending', 'descending']).optional().describe('The default is ascending.'),
      })
      .optional()
      .describe("The order the rows start in. The default is the query's own. Viewers can sort by any heading."),
    rowsPerPage: z.literal([25, 50, 100, 'all']).optional().describe('The default is 50.'),
  })
  .superRefine((config, context) => {
    const problem = (path: (string | number)[], message: string) => context.addIssue({ code: 'custom', path, message });
    config.columns?.forEach((column, i) => checkShade(column.shade, ['columns', i, 'shade'], context));
    config.colorRules?.forEach((rule, i) => {
      const at = (field: string) => ['colorRules', i, field];
      if (rule.test === 'is' || rule.test === 'is-not' || rule.test === 'contains') {
        if (rule.value === undefined) {
          problem(at('value'), `"${rule.test}" needs a "value" to compare with.`);
        }
      } else if ((numberTests as readonly string[]).includes(rule.test)) {
        if (rule.number === undefined) {
          problem(at('number'), `"${rule.test}" needs a "number" to compare with.`);
        }
        if (rule.test === 'between' && rule.to === undefined) {
          problem(at('to'), '"between" needs a "to" for the top of the range.');
        }
        if (rule.test === 'between' && rule.number !== undefined && rule.to !== undefined && rule.to < rule.number) {
          problem(at('to'), '"to" must be at least "number".');
        }
      }
      if (rule.background === undefined && rule.textColor === undefined) {
        problem(at('background'), 'Choose a background, a text color, or both.');
      }
    });
  });

/** One way a matrix lays out the values of a column. */
const matrixAxis = (what: string) =>
  z.strictObject({
    column: columnName.describe(`Its values become the ${what}.`),
    label: text.optional().describe("The default is the column's name."),
    sort: z
      .enum(['none', 'name', 'total'])
      .optional()
      .describe("The query's own order, by name, or largest total first, which needs a summary."),
  });

/** A pivot table: one column's values down the side, another's across the top, and a value where they meet. */
const matrixChart = z
  .strictObject({
    ...common,
    type: z.literal('matrix'),
    rows: matrixAxis('rows'),
    columns: matrixAxis('columns'),
    value: z.strictObject({
      column: columnName.describe('The value in each cell.'),
      label: text.optional().describe("The default is the column's name."),
      format: valueFormat.optional(),
    }),
    summary: z
      .enum(['none', 'sum', 'average', 'count', 'min', 'max'])
      .optional()
      .describe('How to combine several rows that fall in one cell. The default, none, allows only one.'),
    totals: z.boolean().optional().describe('Adds a total row and column, combined with the summary.'),
    shading: z
      .strictObject({
        show: z.boolean().optional().describe('The default is true.'),
        ...shadeSettings,
      })
      .optional()
      .describe('Shades cells by value: by default from light, for small values, to dark, for large ones.'),
  })
  .superRefine((config, context) => {
    checkShade(config.shading, ['shading'], context);
    const none = (config.summary ?? 'none') === 'none';
    if (none && config.totals) {
      context.addIssue({
        code: 'custom',
        path: ['totals'],
        message: 'Totals need a summary that says how to combine the rows, such as sum.',
      });
    }
    for (const axis of ['rows', 'columns'] as const) {
      if (none && config[axis].sort === 'total') {
        context.addIssue({
          code: 'custom',
          path: [axis, 'sort'],
          message: 'Sorting by total needs a summary that says how to combine the rows, such as sum.',
        });
      }
    }
  });

export const chartConfigSchema = z.discriminatedUnion('type', [
  seriesChart,
  pieChart,
  treemapChart,
  scatterChart,
  funnelChart,
  distributionChart,
  abTestChart,
  numberChart,
  tableChart,
  matrixChart,
]);

export type ChartConfig = z.infer<typeof chartConfigSchema>;
export type ChartType = ChartConfig['type'];
export type SeriesChartConfig = z.infer<typeof seriesChart>;
export type HighlightConfig = z.infer<typeof highlight>;
export type PieChartConfig = z.infer<typeof pieChart>;
export type TreemapChartConfig = z.infer<typeof treemapChart>;
export type FunnelChartConfig = z.infer<typeof funnelChart>;
export type DistributionChartConfig = z.infer<typeof distributionChart>;
export type AbTestChartConfig = z.infer<typeof abTestChart>;
export type NumberChartConfig = z.infer<typeof numberChart>;
export type AbTestKind = (typeof abTestKinds)[number];
export type TableChartConfig = z.infer<typeof tableChart>;
export type MatrixChartConfig = z.infer<typeof matrixChart>;
export type ShadeConfig = NonNullable<z.infer<typeof tableColumn>['shade']>;
export type TableColumnConfig = z.infer<typeof tableColumn>;
export type ColorRuleConfig = z.infer<typeof colorRule>;
export type ScatterChartConfig = z.infer<typeof scatterChart>;
export type SeriesConfig = SeriesChartConfig['series'][number];
export type YAxisConfig = NonNullable<SeriesChartConfig['y']>[number];
export type Format = z.infer<typeof format>;
export type ValueFormat = z.infer<typeof valueFormat>;

/** The format as JSON Schema, for editors, the backend, and AI. */
export function chartJsonSchema() {
  return { title: 'Glint chart config', ...z.toJSONSchema(chartConfigSchema) };
}
