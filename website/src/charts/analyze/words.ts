import type { SeriesChartConfig } from '../config';
import { amountFormatter, formatTime, parseTime } from '../format';
import type { Analysis, Note, Range, Trend } from './analysis';

/*
 * Puts an analysis into words. They say what the numbers are, and how to read
 * them, and leave what they mean to the reader: never that something is
 * increasing, unusual, better, or worse.
 */

type Row = [name: string, value: string];

export interface Words {
  average: string;
  median: string;
  /** Each percentile and its value, such as "25th $6,150". */
  percentiles: string[];
  /** Without rows, the text says why there's none. */
  trend: { rows: Row[]; text: string[] };
  range: { rows: Row[]; text: string[] };
  summary: Row[];
  /** What was left out, or may be missing. */
  notes: string[];
}

/** A share without its sign, such as "14%", "4.3%", or "0.2%". */
export function percent(share: number): string {
  const size = Math.abs(share);
  return new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: size < 0.0995 ? 1 : 0 }).format(size);
}

/** Such as "25th", "1st", or "99.9th". */
export function percentileName(percent: number): string {
  const ends: Record<string, string> = { one: 'st', two: 'nd', few: 'rd' };
  const end = Number.isInteger(percent) ? ends[new Intl.PluralRules('en', { type: 'ordinal' }).select(percent)] : undefined;
  return `${percent.toLocaleString()}${end ?? 'th'}`;
}

const twoDecimals = (value: number) =>
  new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);

/** R² with two decimals, or a dash when every value is the same. */
export const writeRSquared = (rSquared: number | null) => (rSquared === null ? '–' : twoDecimals(rSquared));

/** How the values of one chart are written. */
export interface Writer {
  amount: (value: number) => string;
  /** What X holds. */
  place: (at: string | null) => string;
}

export function writer({ settings, axis, values }: Analysis, config: SeriesChartConfig): Writer {
  const own = config.series[settings?.series ?? 0]?.axis;
  const amount = amountFormatter((config.y?.find(({ id }) => id === own) ?? config.y?.[0])?.format);
  const times = axis === 'dates' ? values.flatMap(({ at }) => (at === null ? [] : (parseTime(at) ?? []))) : [];
  const day = 24 * 60 * 60 * 1000;
  const hasHours = times.some((time) => time % day !== 0);
  const clock = times.some((time) => time % 60_000 !== 0) ? ', HH:mm:ss' : ', HH:mm';
  const year = new Set(times.map((time) => new Date(time).getUTCFullYear())).size > 1 ? ', YYYY' : '';
  const monthly = !hasHours && times.length > 1 && times.every((time) => new Date(time).getUTCDate() === 1);
  const pattern = monthly ? 'MMMM YYYY' : `dddd, MMMM D${year}${hasHours ? clock : ''}`;
  const place = (at: string | null) => {
    const time = axis === 'dates' && at !== null ? parseTime(at) : null;
    return time === null ? (at ?? 'null') : formatTime(time, pattern);
  };
  return { amount, place };
}

const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;

/** Null if there's nothing at all, which describeProblem explains. */
export function describe(analysis: Analysis, config: SeriesChartConfig): Words | null {
  const { summary, trend, range, settings, notes } = analysis;
  if (!summary || !settings) {
    return null;
  }
  const write = writer(analysis, config);
  const at = (extreme: { value: number; at: string | null }) => `${write.amount(extreme.value)}, ${write.place(extreme.at)}`;
  return {
    average: write.amount(summary.average),
    median: write.amount(summary.median),
    percentiles: summary.percentiles.map(({ percent, value }) => `${percentileName(percent)} ${write.amount(value)}`),
    trend: trend
      ? { rows: describeTrend(trend, write), text: explainRSquared(trend, summary.count) }
      : { rows: [], text: [whyNoTrend(analysis)] },
    range: range
      ? {
          rows: describeRange(range, summary.count, write),
          text: trend ? [] : ['It’s around the average, since there’s no trend line.'],
        }
      : { rows: [], text: [whyNoRange(analysis)] },
    summary: [
      ['Values', summary.count.toLocaleString()],
      ['Lowest', at(summary.lowest)],
      ['Highest', at(summary.highest)],
      ...(summary.deviation === null ? [] : [['Standard deviation', write.amount(summary.deviation)] as Row]),
    ],
    notes: notes.map((note) => describeNote(note, write)),
  };
}

const problems: Record<NonNullable<Analysis['problem']>, string> = {
  chartType: 'Analyze works with bar and line charts.',
  column: 'The chart names a column that the results don’t have.',
  series: 'The results don’t have this series.',
  notNumbers: 'Some of these values aren’t numbers.',
  empty: 'There are no values to look at.',
};

export const describeProblem = (problem: NonNullable<Analysis['problem']>) => problems[problem];

export const stackedReason =
  'This series is stacked, so its values don’t start at zero, and lines would be at the wrong height.';

function whyNoTrend({ axis, summary }: Analysis): string {
  if (axis === 'names') {
    return 'The X axis holds names, which have no order for a trend line to follow.';
  }
  return summary!.count < 2
    ? `A trend line needs 2 values, and there’s only ${summary!.count}.`
    : 'A trend line needs values in 2 places along X, and these are all in one.';
}

const whyNoRange = ({ summary }: Analysis) =>
  `A range needs 3 values, and there ${summary!.count === 1 ? 'is' : 'are'} only ${summary!.count}.`;

/** With its sign, such as "+$31" or "−4%". Zero has none. */
function signed(value: number, write: (size: number) => string): string {
  const size = write(Math.abs(value));
  return size === write(0) ? size : `${value < 0 ? '−' : '+'}${size}`;
}

const per: Record<Trend['per'], string> = { hour: 'an hour', day: 'a day', one: 'for each 1 along X' };

function describeTrend({ start, end, share, slope, per: unit, rSquared }: Trend, { amount }: Writer): Row[] {
  return [
    ['Start to end', `${amount(start)} to ${amount(end)}${share === null ? '' : ` (${signed(share, percent)})`}`],
    ['Slope', `${signed(slope, amount)} ${per[unit]}`],
    ['R²', writeRSquared(rSquared)],
  ];
}

/** With fewer values than this, chance alone gives an R² that could be taken for more. */
const fewValues = 20;

/** What R² says on this chart. */
function explainRSquared({ rSquared, rSquaredByChance }: Trend, count: number): string[] {
  if (rSquared === null) {
    return ['Every value is the same, so there are no ups and downs for the line to account for.'];
  }
  if (count === 2) {
    return ['With 2 values, the line always goes through both, so R² says nothing.'];
  }
  const share = percent(rSquared);
  return [
    `The line accounts for ${share} of the ups and downs.${share === percent(1) ? '' : ' The rest is how far values are from it.'}`,
    ...(count < fewValues ? [`With ${count} values, chance alone gives about ${twoDecimals(rSquaredByChance)}.`] : []),
  ];
}

function describeRange({ width, share, inside }: Range, count: number, { amount }: Writer): Row[] {
  return [
    ['Width', `±${amount(width)}${share === null ? '' : ` (${percent(share)} of the average)`}`],
    ['Values inside', `${inside.toLocaleString()} of ${count.toLocaleString()} (${percent(inside / count)})`],
  ];
}

function describeNote(note: Note, write: Writer): string {
  switch (note.code) {
    case 'nulls':
      return `${plural(note.count, 'row')} without a value ${note.count === 1 ? 'isn’t' : 'aren’t'} counted.`;
    case 'lastLeftOut':
      return `${write.place(note.at)} is left out.`;
    case 'cutOff':
      return 'The results were cut off, so these numbers are only for the rows that were loaded.';
  }
}
