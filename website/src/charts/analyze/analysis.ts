import type { ChartConfig } from '../config';
import type { ChartData } from '../resolve';

/*
 * What the chart analysis is asked, and what it answers. These match the Rust
 * types in analysis/src, which say more about each. A test compares the two on
 * real answers.
 */

export type Confidence = 90 | 95 | 99;
export type MissingDates = 'skip' | 'zero';

/** Whatever isn't chosen comes from the chart's config, then from the defaults. */
export interface Choices {
  /** An index into the config's series. */
  series?: number;
  /** For a split series, the value it's for. NULL is "null". */
  group?: string;
  confidence?: Confidence;
  missingDates?: MissingDates;
}

/** What can be drawn on the chart. */
export const lineNames = ['range', 'outside', 'trend', 'average', 'median'] as const;
export type LineName = (typeof lineNames)[number];

/** Everything chosen under Analyze. */
export interface AnalyzeSettings extends Choices {
  show: LineName[];
}

export const firstSettings: AnalyzeSettings = { show: ['range', 'outside', 'trend'] };

export interface AnalysisRequest {
  config: ChartConfig;
  data: ChartData;
  /** The time now on the clock of the data's time zone, such as "2026-12-23T14:05". */
  now?: string;
  choices?: Choices;
}

export interface Settings {
  series: number;
  group: string | null;
  confidence: Confidence;
  missingDates: MissingDates;
}

export type Step = 'hour' | 'day' | 'week' | 'month';

/** Dates are as "2026-12-01", or "2026-12-01T14:00" for hourly values. */
export interface Analysis {
  /** Why there's nothing at all, if there isn't. */
  problem: 'chartType' | 'column' | 'series' | 'notNumbers' | 'empty' | null;
  settings: Settings | null;
  step: Step | null;
  summary: Summary | null;
  /** Why there's only a summary, if so. */
  limit: Limit | null;
  notes: Note[];
  trend: Trend | null;
  change: Change | null;
  patterns: Pattern[];
  values: Judged[];
  /** How many values fall outside their range by chance. */
  outsideByChance: number | null;
  latest: Period | null;
  /** The latest calendar weeks and months, newest first. */
  periods: Period[];
}

export interface Summary {
  count: number;
  average: number;
  median: number;
  lowest: { value: number; at: string | null };
  highest: { value: number; at: string | null };
  /** Half of the values are between these. */
  middleLow: number;
  middleHigh: number;
  /** Whether a few large or small values pull the average away from the median. */
  pulled: boolean;
}

export type Limit =
  | { code: 'noDates' | 'unreadableDate' | 'spacing' | 'cutOff' | 'constant' | 'wanders' }
  | { code: 'repeated'; at: string }
  | { code: 'sparse'; count: number; of: number }
  | { code: 'history'; have: number; need: number };

export type Note =
  | { code: 'unfinished' | 'firstPeriod'; at: string }
  | { code: 'missingSkipped' | 'missingZero'; count: number; of: number }
  | { code: 'nulls' | 'latest'; count: number }
  | { code: 'closed'; weekday: number }
  | { code: 'cutOff' | 'smallCounts' | 'underAYear' };

/** The best estimate, and the range it could be in. */
export interface Range {
  value: number;
  low: number;
  high: number;
}

export interface Trend {
  direction: 'increasing' | 'decreasing' | 'steady' | 'unclear';
  per: 'week' | 'month' | 'year';
  amount: Range;
  /** As a share, such as 0.04 for 4%. Null for values that can be negative. */
  share: Range | null;
  /** The share over the whole chart. */
  overall: Range | null;
  chance: number;
}

export interface Change {
  at: string;
  before: number;
  after: number;
  share: number | null;
}

export interface Pattern {
  kind: 'weekday' | 'hour' | 'weekOfMonth' | 'month' | 'quarter';
  /** Whether the chart is long enough to tell a pattern from something that happened once. */
  repeats: boolean;
  /** Whether chance hardly explains the differences. */
  clear: boolean;
  parts: { part: number; amount: number; share: number | null }[];
}

export type Place = 'inside' | 'above' | 'below';

export interface Judged {
  at: string;
  value: number;
  /** Stands for a date without a row. */
  filled?: boolean;
  expected: number;
  /** The trend at this date, without patterns. */
  trend: number;
  /** Null when single values can't be judged. */
  low: number | null;
  high: number | null;
  place: Place | null;
  /** So far outside the range that chance hardly explains it. */
  far?: boolean;
}

export interface Period {
  kind: 'latest' | 'week' | 'month';
  from: string;
  to: string;
  count: number;
  of: number;
  average: number;
  expected: number;
  low: number;
  high: number;
  place: Place;
  chance: number;
}
