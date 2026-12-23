import type { SeriesChartConfig } from '../config';
import { amountFormatter, formatTime, parseTime } from '../format';
import type { Analysis, Change, Limit, LineName, Note, Pattern, Range, Step, Trend } from './analysis';

/*
 * Puts an analysis into words. They say what's higher, lower, increasing, or
 * decreasing, and never whether that's good or bad. The chart itself shows which
 * values are outside what's expected.
 */

/** One thing to say, with a title of a word or a few. */
export interface Fact {
  title: string;
  text: string;
}

export interface Words {
  /** Why nothing can be said about change over time, if it can't. */
  limit: Fact | null;
  /** How values move: to another level, or along a trend. */
  moves: Fact[];
  /** What the confidence means for this chart. Null if values aren't judged. */
  confidence: string | null;
  patterns: PatternWords[];
  summary: [name: string, value: string][];
  /** Why the average and median differ, if they do. */
  pulled: string | null;
  /** What was left out, or counted in a special way. */
  notes: string[];
}

/** A way to compare dates, such as by the day of the week. */
export interface PatternWords {
  kind: Pattern['kind'];
  title: string;
  /** Why it can't be shown for this chart, in a few words. */
  missing: string | null;
  /** What one part is, such as "Day". */
  part: string;
  parts: [name: string, difference: string][];
  /** How its differences are worked out. */
  about: string[];
  /** Why its differences may mean nothing, if so. */
  doubt: string | null;
}

/** How the values of one chart are written. */
export interface Writer {
  amount: (value: number) => string;
  /** A date, or whatever X holds. */
  date: (at: string) => string;
}

const each: Record<Step, string> = { hour: 'an hour', day: 'a day', week: 'a week', month: 'a month' };
const fromFinest: Step[] = ['hour', 'day', 'week', 'month'];
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** A share without its sign, such as "14%", "4.3%", or "0.2%". */
export function percent(share: number): string {
  const size = Math.abs(share);
  return new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: size < 0.0995 ? 1 : 0 }).format(size);
}

export function writer(analysis: Analysis, config: SeriesChartConfig): Writer {
  const axis = config.series[analysis.settings?.series ?? 0]?.axis;
  const amount = amountFormatter((config.y?.find(({ id }) => id === axis) ?? config.y?.[0])?.format);
  const { step, values, summary } = analysis;
  const seen = values.length > 0 ? [values[0]!.at, values.at(-1)!.at] : [summary?.lowest.at, summary?.highest.at];
  const years = new Set(seen.map((at) => at?.slice(0, 4)));
  const year = years.size > 1 ? ', YYYY' : '';

  const date = (at: string) => {
    const time = /^\d{4,6}-\d\d-\d\d/.test(at) ? parseTime(at) : null;
    if (time === null) {
      return at;
    }
    if (step === 'week') {
      return `the week of ${formatTime(time, `MMMM D${year}`)}`;
    }
    if (step === 'month') {
      return formatTime(time, 'MMMM YYYY');
    }
    return formatTime(time, `dddd, MMMM D${year}${at.includes('T') ? ', HH:mm' : ''}`);
  };
  return { amount, date };
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;

export function describe(analysis: Analysis, config: SeriesChartConfig): Words {
  const write = writer(analysis, config);
  return {
    limit: findLimit(analysis, write),
    moves: findMoves(analysis, write),
    confidence: describeConfidence(analysis, write),
    patterns: describePatterns(analysis, write),
    summary: summarize(analysis, write),
    pulled: analysis.summary?.pulled
      ? `A few ${analysis.summary.average > analysis.summary.median ? 'large' : 'small'} values pull the average away from the median, so the median says more about a typical value.`
      : null,
    notes: [
      ...describeLeftOut(analysis),
      ...analysis.notes.map((note) => describeNote(note, analysis, write)),
    ],
  };
}

function findLimit(analysis: Analysis, write: Writer): Fact | null {
  const { problem, limit } = analysis;
  if (problem) {
    return { title: 'Can’t tell', text: problems[problem] };
  }
  return limit && { title: limit.code === 'constant' ? 'No change' : 'Can’t tell', text: describeLimit(limit, analysis, write) };
}

function findMoves({ change, trend }: Analysis, write: Writer): Fact[] {
  return [
    change && { title: 'Changed', text: describeChange(change, write) },
    trend && { title: directions[trend.direction], text: describeTrend(trend, write) },
  ].filter((fact) => fact !== null);
}

const directions: Record<Trend['direction'], string> = {
  increasing: 'Increasing',
  decreasing: 'Decreasing',
  steady: 'Steady',
  unclear: 'No clear trend',
};

const problems: Record<NonNullable<Analysis['problem']>, string> = {
  chartType: 'Analyze works with bar and line charts.',
  column: 'The chart names a column that the results don’t have.',
  series: 'The results don’t have this series.',
  notNumbers: 'Some of these values aren’t numbers.',
  empty: 'There are no values to look at.',
};

/** Why a chart can't draw some of the lines it keeps, or null if it can. */
export function describeMissingLines(analysis: Analysis, config: SeriesChartConfig, show: readonly LineName[]): string | null {
  const { problem, limit, settings, values } = analysis;
  const reason = () => {
    if (problem) {
      return problems[problem];
    }
    if (config.series[settings!.series]!.stack !== undefined) {
      return stackedReason;
    }
    if (show.every((line) => line === 'average' || line === 'median')) {
      return null;
    }
    if (limit) {
      return describeLimit(limit, analysis, writer(analysis, config));
    }
    const needsRange = show.includes('range') || show.includes('outside');
    return needsRange && values.every(({ low }) => low === null) ? 'Counts this small have no range for single values.' : null;
  };
  const text = reason();
  return text && `Some lines from Analyze aren’t shown. ${text}`;
}

export const stackedReason =
  'This series is stacked, so its values don’t start at zero, and lines would be at the wrong height.';

function describeLimit(limit: Limit, analysis: Analysis, write: Writer): string {
  switch (limit.code) {
    case 'noDates':
      return 'The X axis has no dates, so there’s nothing to compare over time.';
    case 'unreadableDate':
      return 'Some of the dates on the X axis can’t be read.';
    case 'spacing':
      return 'The dates are uneven, such as with one row for each order. Group them by day in the SQL to compare them.';
    case 'repeated':
      return `There are several values for ${write.date(limit.at)}. Add them up in the SQL, so that each date has one.`;
    case 'sparse':
      return `${limit.count.toLocaleString()} of ${plural(limit.of, analysis.step ?? 'date')} have no row. Count them as 0, or group by a longer time in the SQL.`;
    case 'cutOff':
      return 'The query returned more rows than Glint loads, and the others could change the answer.';
    case 'constant':
      return `Every value is ${write.amount(analysis.summary!.median)}.`;
    case 'wanders':
      return 'These values have no usual level to compare with. Each one mostly follows from the one before it, as an account balance does.';
    case 'history': {
      const unit = analysis.step === 'week' || analysis.step === 'month' ? analysis.step : 'day';
      return `Needs ${plural(limit.need, unit)} to say what’s normal. This chart has ${limit.have.toLocaleString()}.`;
    }
  }
}

function describeChange({ at, before, after, share }: Change, write: Writer): string {
  const size = share === null ? write.amount(Math.abs(after - before)) : percent(share);
  return `Since about ${write.date(at)}, values have been around ${size} ${after > before ? 'higher' : 'lower'}.`;
}

function describeTrend({ direction, per, amount, share, overall }: Trend, write: Writer): string {
  const size = share ? percent : (value: number) => write.amount(Math.abs(value));
  const rate = share ?? amount;
  if (direction === 'increasing' || direction === 'decreasing') {
    const [least, most] = [rate.low, rate.high].map(Math.abs).sort((a, b) => a - b) as [number, number];
    return `By about ${size(rate.value)} a ${per} (between ${size(least)} and ${size(most)}).`;
  }
  const range: Range = overall ?? rate;
  const change = (value: number) => {
    const text = size(value);
    return text === size(0) ? 'no change' : `${text} ${value < 0 ? 'lower' : 'higher'}`;
  };
  const over = overall ? 'by the end of the chart' : `after a ${per}`;
  return direction === 'steady'
    ? `Values are between ${change(range.low)} and ${change(range.high)} ${over}, which can’t be told apart from no trend.`
    : `Values vary too much to say. Anything between ${change(range.low)} and ${change(range.high)} ${over} fits them.`;
}

/** How far off a value has to be, which is about the same for each of them, as a share of what's expected. */
function describeConfidence({ settings, values, step }: Analysis, write: Writer): string | null {
  const ranges = values.flatMap(({ expected, low, high }) => (low === null || high === null ? [] : [{ expected, low, high }]));
  if (!settings || !step || ranges.length === 0) {
    return null;
  }
  const middle = (sizes: number[]) => sizes.sort((a, b) => a - b)[Math.floor(sizes.length / 2)]!;
  const size = ranges.every(({ expected, low }) => expected > 0 && low >= 0)
    ? percent(middle(ranges.map(({ expected, low, high }) => (high - low) / 2 / expected)))
    : write.amount(middle(ranges.map(({ low, high }) => (high - low) / 2)));
  return `At ${settings.confidence}%, ${each[step]} has to be about ${size} off to be outside the expected range.`;
}

/** Each way to compare dates, and the longest step that values can have for it. */
const ways: { kind: Pattern['kind']; title: string; part: string; upTo: Step }[] = [
  { kind: 'weekday', title: 'Day of the week', part: 'Day', upTo: 'day' },
  { kind: 'hour', title: 'Hour of the day', part: 'Hour', upTo: 'hour' },
  { kind: 'weekOfMonth', title: 'Week of the month', part: 'Days', upTo: 'week' },
  { kind: 'month', title: 'Month', part: 'Month', upTo: 'month' },
  { kind: 'quarter', title: 'Quarter', part: 'Quarter', upTo: 'month' },
];

function partName(kind: Pattern['kind'], part: number): string {
  switch (kind) {
    case 'weekday':
      return weekdays[part - 1]!;
    case 'hour':
      return `${String(part).padStart(2, '0')}:00`;
    case 'weekOfMonth':
      return part < 5 ? `${part * 7 - 6} to ${part * 7}` : '29 to the end';
    case 'month':
      return formatTime(Date.UTC(2000, part - 1, 1), 'MMMM');
    case 'quarter':
      return `Q${part}`;
  }
}

/** Every way to compare dates, so that one that this chart can't have says why. */
function describePatterns({ patterns, step }: Analysis, write: Writer): PatternWords[] {
  if (patterns.length === 0 || !step) {
    return [];
  }
  const difference = ({ amount, share }: Pattern['parts'][number]) => {
    const text = share === null ? write.amount(Math.abs(amount)) : percent(share);
    const none = text === (share === null ? write.amount(0) : percent(0));
    return none ? 'About average' : `${text} ${amount < 0 ? 'lower' : 'higher'}`;
  };
  return ways
    .filter(({ kind }) => kind !== 'hour' || step === 'hour')
    .map(({ kind, title, part, upTo }) => {
      const found = patterns.find((pattern) => pattern.kind === kind);
      const tooCoarse = fromFinest.indexOf(step) > fromFinest.indexOf(upTo);
      return {
        kind,
        title,
        part,
        missing: found ? null : tooCoarse ? `needs ${upTo === 'day' ? 'daily' : 'weekly'} values` : 'too few values',
        parts: found?.parts.map((one) => [partName(kind, one.part), difference(one)] as [string, string]) ?? [],
        about: found ? explainPattern(found, step) : [],
        doubt: found ? describeDoubt(found) : null,
      };
    });
}

/** Says how a pattern's table is worked out, such as "Glint takes the average day in each month". */
function explainPattern({ kind, repeats }: Pattern, step: Step): string[] {
  const [average, name, example] = {
    weekday:
      step === 'day'
        ? ['average for each day of the week', 'Saturday', 'Saturday']
        : [`average ${step} on each day of the week`, 'Saturday', `${step} on a Saturday`],
    hour: ['average for each hour of the day', '14:00', 'value at 14:00'],
    weekOfMonth:
      step === 'week'
        ? ['average for the weeks starting in each part of the month', '1 to 7', 'week starting from the 1st to the 7th']
        : [`average ${step} in each week of the month`, '1 to 7', `${step} from the 1st to the 7th`],
    month:
      step === 'month'
        ? ['average for each month of the year', 'March', 'March']
        : [`average ${step} in each month`, 'March', `${step} in March`],
    quarter: [`average ${step} in each quarter`, 'Q1', `${step} in Q1`],
  }[kind] as [string, string, string];
  return [
    `Glint takes the ${average}, then compares each one with the average of them all.`,
    `For example, “10% higher” for ${name} means that the average ${example} is 10% above that.`,
    // Months and quarters that come only once are compared as they are.
    repeats || kind === 'weekOfMonth'
      ? 'Trends and unusual values are evened out first, so that they don’t skew it.'
      : 'Unusual values are evened out first, so that they don’t skew it.',
  ];
}

function describeDoubt({ kind, repeats, clear }: Pattern): string | null {
  if (!repeats) {
    return kind === 'weekOfMonth'
      ? 'With under 3 months of values, this may not be a pattern.'
      : 'With under 2 years of values, this can be a trend rather than a pattern.';
  }
  return clear ? null : 'Differences this small could be chance.';
}

function summarize({ summary }: Analysis, write: Writer): Words['summary'] {
  if (!summary) {
    return [];
  }
  const extreme = ({ value, at }: { value: number; at: string | null }) =>
    at === null ? write.amount(value) : `${write.amount(value)}, ${write.date(at)}`;
  return [
    ['Average', write.amount(summary.average)],
    ['Median', write.amount(summary.median)],
    ['Lowest', extreme(summary.lowest)],
    ['Highest', extreme(summary.highest)],
    ['Middle half', `${write.amount(summary.middleLow)} to ${write.amount(summary.middleHigh)}`],
  ];
}

/** The analysis leaves a different last period out of what's normal, so that it isn't taken for a trend. */
function describeLeftOut({ latest, step }: Analysis): string[] {
  if (!latest || latest.place === 'inside') {
    return [];
  }
  return [
    step === 'week' || step === 'month'
      ? `The latest ${step} is outside what’s expected, so the trend and patterns leave it out.`
      : 'The last 7 days are outside what’s expected, so the trend and patterns leave them out.',
  ];
}

function describeNote(note: Note, { step }: Analysis, write: Writer): string {
  const unit = step ?? 'date';
  switch (note.code) {
    case 'unfinished':
      return `${unit === 'day' ? 'Today' : `This ${unit}`} isn’t over, so it isn’t included.`;
    case 'firstPeriod':
      return `${capital(write.date(note.at))} is left out, since the query’s dates may have cut it short.`;
    case 'missingSkipped':
      return `${note.count.toLocaleString()} of ${plural(note.of, unit)} have no row, and are left out.`;
    case 'missingZero':
      return `${note.count.toLocaleString()} of ${plural(note.of, unit)} have no row, and count as 0.`;
    case 'nulls':
      return note.count === 1 ? '1 value is null, and is left out.' : `${note.count.toLocaleString()} values are null, and are left out.`;
    case 'closed':
      return `${weekdays[note.weekday - 1]!}s never have a row.`;
    case 'latest':
      return `Only the latest ${note.count.toLocaleString()} values are compared.`;
    case 'cutOff':
      return 'The results were cut off, so these numbers are only for the rows that were loaded.';
    case 'smallCounts':
      return `Counts this small vary a lot by chance, so a single ${unit} isn’t judged. Grouping by a longer time in the SQL gives clearer answers.`;
    case 'underAYear':
      return 'With under a year of values, a yearly peak can look like a trend or a change.';
  }
}
