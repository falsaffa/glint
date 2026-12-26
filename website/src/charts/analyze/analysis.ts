import type { ChartConfig, SeriesChartConfig } from '../config';
import type { ChartData } from '../resolve';

/*
 * What the chart analysis is asked, and what it answers. These match the Rust
 * types in analysis/src, which say more about each. A test compares the two on
 * real answers.
 */

export type Confidence = 90 | 95 | 99;

/** Whatever isn't chosen comes from the chart's config, then from the defaults. */
export interface Choices {
  /** An index into the config's series. */
  series?: number;
  /** For a split series, the value it's for. NULL is "null". */
  group?: string;
  /** How much of the values the range should hold, in percent. */
  confidence?: Confidence;
  /** Such as [25, 75]. */
  percentiles?: number[];
  leaveOutLast?: boolean;
}

/** What can be drawn on the chart, besides the percentiles, which are drawn once they're chosen. */
export const lineNames = ['range', 'outside', 'trend', 'average', 'median'] as const;
export type LineName = (typeof lineNames)[number];

/** How the lines look, where that differs from the default: their series' color, a little lighter, and dotted. */
export type LineStyles = NonNullable<NonNullable<SeriesChartConfig['analysis']>['styles']>;
export type LineStyle = NonNullable<LineStyles[keyof LineStyles]>;
export type StyledLine = keyof LineStyles;

/** What's chosen for one series. */
export interface SeriesLines extends Omit<Choices, 'leaveOutLast'> {
  show: LineName[];
  styles?: LineStyles;
}

/** Everything chosen under Analyze: for one series, and any others with lines. */
export interface AnalyzeSettings extends SeriesLines {
  /** For every series, since it's about where the chart ends. */
  leaveOutLast?: boolean;
  others?: SeriesLines[];
}

/** Nothing is drawn until someone asks for it. The panel has the numbers either way. */
export const firstSettings: AnalyzeSettings = { show: [] };

/** Whether any line is chosen for a series. */
export const drawsAnything = ({ show, percentiles = [] }: SeriesLines) => show.length > 0 || percentiles.length > 0;

/** What's chosen for each series, one by one. */
export function eachSeries({ others = [], ...first }: AnalyzeSettings): SeriesLines[] {
  delete first.leaveOutLast;
  return [first, ...others];
}

/** Puts back together what eachSeries took apart. A series with nothing chosen is left out, unless it's the only one. */
export function allSeries(each: SeriesLines[], leaveOutLast: boolean | undefined): AnalyzeSettings {
  const chosen = each.filter((lines) => drawsAnything(lines) || (lines.confidence ?? 95) !== 95 || lines.styles);
  const [first = each[0] ?? firstSettings, ...others] = chosen;
  return { ...first, ...(leaveOutLast && { leaveOutLast }), ...(others.length > 0 && { others }) };
}

export interface AnalysisRequest {
  config: ChartConfig;
  data: ChartData;
  choices?: Choices;
}

export interface Settings {
  series: number;
  group: string | null;
  confidence: Confidence;
  percentiles: number[];
  leaveOutLast: boolean;
}

export interface Analysis {
  /** Why there's nothing at all, if there isn't. */
  problem: 'chartType' | 'column' | 'series' | 'notNumbers' | 'empty' | null;
  settings: Settings | null;
  /** What X holds. A trend line needs dates or numbers, since names have no order to follow. */
  axis: 'dates' | 'numbers' | 'names' | null;
  notes: Note[];
  summary: Summary | null;
  /** Null with fewer than two values, or names. */
  trend: Trend | null;
  /** Null with fewer than three values. */
  range: Range | null;
  /** Every value that was used, in order. */
  values: Placed[];
}

export type Note =
  | { code: 'nulls'; count: number }
  /** Where it is on X, as the database printed it. */
  | { code: 'lastLeftOut'; at: string | null }
  | { code: 'cutOff' };

export interface Summary {
  count: number;
  average: number;
  median: number;
  percentiles: { percent: number; value: number }[];
  lowest: { value: number; at: string | null };
  highest: { value: number; at: string | null };
  /** The sample standard deviation. Null for a single value. */
  deviation: number | null;
}

export interface Trend {
  /** The line at the first value, and at the last. */
  start: number;
  end: number;
  /** From the start to the end, such as 0.04 for 4%. Null if values or the line are negative. */
  share: number | null;
  /** What the slope is for: an hour, a day, or 1 on an X of numbers. */
  per: 'hour' | 'day' | 'one';
  slope: number;
  /** From 0 to 1. Null if every value is the same. */
  rSquared: number | null;
  /** What R² is on average for this many values with no trend at all. */
  rSquaredByChance: number;
}

export interface Range {
  /** How far it reaches either way, in the middle of the chart. */
  width: number;
  /** The same as a share of the average. Null if values are negative. */
  share: number | null;
  /** How many values are inside. */
  inside: number;
}

/** A value, with the trend line and the range where it is. */
export interface Placed {
  /** What X holds, as the database printed it. */
  at: string | null;
  value: number;
  trend: number | null;
  low: number | null;
  high: number | null;
  place: 'inside' | 'above' | 'below' | null;
}
