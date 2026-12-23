import type { SeriesChartConfig } from '../config';
import { amountFormatter, formatTime, parseTime } from '../format';
import type { Analysis, Change, Judged, Limit, LineName, Note, Pattern, Period, Range, Span, Step, Trend } from './analysis';

/*
 * Puts an analysis into words. They say what's different, higher, lower,
 * increasing, or decreasing, and never whether that's good or bad.
 */

/** One thing to say, with a title of a word or a few. */
export interface Fact {
  about: 'limit' | 'latest' | 'value' | 'change' | 'trend';
  title: string;
  text: string;
  /** The dates it's about, which can be marked on the chart. */
  span?: Span;
}

export interface Words {
  /** What matters most, for the top. */
  answer: Fact;
  /** The rest of what's known about change over time. */
  facts: Fact[];
  /** What the confidence means for this chart. Null if it can't be told. */
  confidence: string | null;
  /** How many values are outside the range, and how many to expect. Null if values aren't judged. */
  outside: string | null;
  patterns: PatternWords[];
  /** The latest calendar weeks and months, newest first. */
  weeks: PeriodWords[];
  months: PeriodWords[];
  summary: [name: string, value: string][];
  /** Why the average and median differ, if they do. */
  pulled: string | null;
  /** What was left out, or counted in a special way. */
  notes: string[];
}

export interface PatternWords {
  title: string;
  text: string;
  /** What shows every part. */
  more: string;
  parts: [name: string, difference: string][];
}

/** A week or month, compared with what was expected of it. */
export interface PeriodWords {
  name: string;
  /** Such as "Higher" or "As expected". */
  place: string;
  different: boolean;
  text: string;
  span: Span;
}

/** How the values of one chart are written. */
export interface Writer {
  amount: (value: number) => string;
  /** A date, or whatever X holds. */
  date: (at: string) => string;
  /** A whole week or month, or the last 7 days. */
  period: (period: Period) => string;
}

const each: Record<Step, string> = { hour: 'an hour', day: 'a day', week: 'a week', month: 'a month' };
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
  const period = ({ kind, from, to }: Period) => {
    const [start, end] = [parseTime(from)!, parseTime(to)!];
    if (step === 'week' || step === 'month') {
      return date(from);
    }
    if (kind === 'month') {
      return formatTime(start, 'MMMM YYYY');
    }
    const sameMonth = from.slice(0, 7) === to.slice(0, 7);
    return `${formatTime(start, 'MMMM D')} to ${formatTime(end, sameMonth ? `D${year}` : `MMMM D${year}`)}`;
  };
  return { amount, date, period };
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
const isMarked = (value: Judged) => value.place === 'above' || value.place === 'below';

export function describe(analysis: Analysis, config: SeriesChartConfig): Words {
  const write = writer(analysis, config);
  const facts = findFacts(analysis, write);
  const periods = (kind: Period['kind']) =>
    analysis.periods.filter((period) => period.kind === kind).map((period) => describePeriod(period, analysis.step!, write));
  return {
    answer: facts[0]!,
    facts: facts.slice(1),
    confidence: describeConfidence(analysis, write),
    outside: describeOutside(analysis),
    patterns: analysis.patterns.map((pattern) => describePattern(pattern, write)),
    weeks: periods('week'),
    months: periods('month'),
    summary: summarize(analysis, write),
    pulled: analysis.summary?.pulled
      ? `A few ${analysis.summary.average > analysis.summary.median ? 'large' : 'small'} values pull the average away from the median, so the median says more about a typical value.`
      : null,
    notes: analysis.notes.map((note) => describeNote(note, analysis, write)),
  };
}

/** Everything to say about change over time. What matters most comes first. */
function findFacts(analysis: Analysis, write: Writer): Fact[] {
  const { problem, limit, latest, values, change, trend } = analysis;
  if (problem) {
    return [{ about: 'limit', title: 'Can’t tell', text: problems[problem] }];
  }
  if (limit) {
    const text = describeLimit(limit, analysis, write);
    return [{ about: 'limit', title: limit.code === 'constant' ? 'No change' : 'Can’t tell', text }];
  }
  const moves = trend?.direction === 'increasing' || trend?.direction === 'decreasing';
  const different = latest !== null && latest.place !== 'inside';
  const last = values.at(-1);
  // A low day at the end of a low week adds nothing, and with one value for each week, they're the same.
  const lastStandsOut = last?.far && !(different && last.place === latest.place);
  const single = analysis.step === 'week' || analysis.step === 'month';

  const latestFact: Fact | null = latest && {
    about: 'latest',
    title: different ? 'Different' : 'As expected',
    text: describeLatest(latest, analysis.step!, write),
    span: { from: latest.from, to: latest.to },
  };
  // The analysis leaves a different last period out of the trend.
  const uncounted = single ? `The latest ${analysis.step} isn’t counted.` : 'The last 7 days aren’t counted.';
  const trendFact: Fact | null = trend && {
    about: 'trend',
    title: directions[trend.direction],
    text: different ? `${describeTrend(trend, write)} ${uncounted}` : describeTrend(trend, write),
  };
  const facts = [
    different && latestFact,
    lastStandsOut && { about: 'value' as const, title: 'Different', text: describeValue(last, write), span: { from: last.at, to: last.at } },
    change && { about: 'change' as const, title: 'Changed', text: describeChange(change, write), span: { from: change.at, to: last!.at } },
    moves && trendFact,
    !different && latestFact,
    !moves && trendFact,
  ].filter((fact) => !!fact);
  return facts.length > 0 ? facts : [{ about: 'latest', title: 'As expected', text: 'Nothing stands out.' }];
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

function describeLatest(latest: Period, step: Step, write: Writer): string {
  const { average, low, high, place } = latest;
  const range = `${write.amount(low)} to ${write.amount(high)}`;
  const only = latest.count < latest.of ? ` Only ${latest.count} of ${latest.of} have a value.` : '';
  const [name, verb] =
    step === 'week' || step === 'month'
      ? [`The latest ${step}, ${write.period(latest)},`, 'was']
      : [`The last 7 days, ${write.period(latest)},`, 'averaged'];
  const amount = verb === 'was' ? write.amount(average) : `${write.amount(average)} ${each[step]}`;
  if (place === 'inside') {
    return `${name} ${verb} ${amount}, and ${range} is expected.${only}`;
  }
  const side = place === 'above' ? 'Higher' : 'Lower';
  return `${side} than expected. ${name} ${verb} ${amount}, where ${range} is expected.${only}`;
}

function describePeriod(period: Period, step: Step, write: Writer): PeriodWords {
  const { place, average, low, high, count, of, from, to } = period;
  const only = count < of ? `, with ${count} of ${of} values` : '';
  return {
    name: write.period(period),
    place: { inside: 'As expected', above: 'Higher', below: 'Lower' }[place],
    different: place !== 'inside',
    text: `${write.amount(average)} ${each[step]}${only}. ${write.amount(low)} to ${write.amount(high)} is expected.`,
    span: { from, to },
  };
}

/** Such as "Tuesday, November 24 was far below the expected range: $1,900, where $4,100 to $8,300 is expected." */
export function describeValue(value: Judged, write: Writer): string {
  const side = `${value.far ? 'far ' : ''}${value.place}`;
  const place = value.place === 'inside' ? 'within' : side;
  return `${capital(write.date(value.at))} was ${place} the expected range: ${write.amount(value.value)}, where ${write.amount(value.low!)} to ${write.amount(value.high!)} is expected.`;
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

function describeConfidence({ settings, latest, step }: Analysis, write: Writer): string | null {
  if (!settings || !latest || !step) {
    return null;
  }
  const off = (latest.high - latest.low) / 2;
  const period = step === 'month' ? 'a month' : 'a week';
  const size = latest.expected > 0 && latest.low >= 0 ? percent(off / latest.expected) : write.amount(off);
  return `At ${settings.confidence}%, ${period} has to be about ${size} off to count as different.`;
}

function describeOutside({ values, outsideByChance, step }: Analysis): string | null {
  if (outsideByChance === null || !step) {
    return null;
  }
  const count = values.filter(isMarked).length;
  const chance = Math.round(outsideByChance);
  const expected = chance < 1 ? 'Fewer than 1' : `About ${chance}`;
  return `${count === 0 ? 'None' : count.toLocaleString()} of ${plural(values.length, step)} ${count === 1 ? 'is' : 'are'} outside the expected range. ${expected} would be outside by chance.`;
}

const patternNames: Record<Pattern['kind'], [title: string, part: string]> = {
  weekday: ['Day of the week', 'day'],
  hour: ['Hour of the day', 'hour'],
  partOfMonth: ['Part of the month', 'part'],
  month: ['Month of the year', 'month'],
};

function partName(kind: Pattern['kind'], part: number): string {
  switch (kind) {
    case 'weekday':
      return `${weekdays[part - 1]!}s`;
    case 'hour':
      return `${String(part).padStart(2, '0')}:00`;
    case 'partOfMonth':
      return ['Days 1 to 10', 'Days 11 to 20', 'Days 21 to the end'][part - 1]!;
    case 'month':
      return formatTime(Date.UTC(2000, part - 1, 1), 'MMMM');
  }
}

function describePattern({ kind, parts }: Pattern, write: Writer): PatternWords {
  const difference = ({ amount, share }: Pattern['parts'][number]) => {
    const text = share === null ? write.amount(Math.abs(amount)) : percent(share);
    const none = text === (share === null ? write.amount(0) : percent(0));
    return none ? 'usual' : `${text} ${amount < 0 ? 'lower' : 'higher'}`;
  };
  const sorted = [...parts].sort((a, b) => b.amount - a.amount);
  const [highest, lowest] = [sorted[0]!, sorted.at(-1)!];
  return {
    title: patternNames[kind][0],
    more: `Show each ${patternNames[kind][1]}`,
    text: `${partName(kind, highest.part)} are usually ${difference(highest)} than average, and ${partName(kind, lowest.part).replace('Days', 'days')} ${difference(lowest)}.`,
    parts: parts.map((part) => [partName(kind, part.part), difference(part)]),
  };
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
