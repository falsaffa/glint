import type { SeriesChartConfig } from '../config';
import { resolveChart, type ChartData } from '../resolve';
import { colorAt, type ChartTheme } from '../theme';
import type { AnalysisRequest, Choices, SeriesLines } from './analysis';

export interface SeriesOption {
  value: string;
  /** The name the chart draws it with. */
  label: string;
  series: number;
  group: string | null;
  /** Its place among all the chart's series, which decides its color. */
  place: number;
  /** Its own color, if the config gives it one. */
  color: string | null;
}

const optionKey = (series: number, group: string | null) => JSON.stringify([series, group]);

/** The chart's series, each group of a split one apart. */
export function listSeries(config: SeriesChartConfig, data: ChartData): SeriesOption[] {
  const resolved = resolveChart(config, data);
  if (!resolved.ok || resolved.value.type !== 'series') {
    return [];
  }
  const listed = resolved.value.series.map(({ name, config: own, group, color }, place) => {
    const series = config.series.indexOf(own);
    return { value: optionKey(series, group), label: name, series, group, place, color };
  });
  // The text "null" and NULL are the same group to the analysis.
  return listed.filter(({ value }, i) => listed.findIndex((other) => other.value === value) === i);
}

/** The chosen series, or the first if the chart has changed and it's gone. */
export function chosenSeries(options: SeriesOption[], { series, group }: Choices): SeriesOption | undefined {
  // Without a group, a split series starts with its first.
  return options.find((option) => option.series === (series ?? 0) && (group === undefined || option.group === group)) ?? options[0];
}

/** The color a chart draws a series in. */
export const optionColor = ({ place, color }: SeriesOption, config: SeriesChartConfig, theme: ChartTheme) =>
  colorAt(place, color, config.colors, theme);

const isFor = (lines: SeriesLines, { series, group }: SeriesOption) =>
  (lines.series ?? 0) === series && (lines.group ?? null) === group;

/** What's chosen for a series, or nothing yet. */
export function linesFor(each: SeriesLines[], option: SeriesOption): SeriesLines {
  return each.find((lines) => isFor(lines, option)) ?? { series: option.series, group: option.group ?? undefined, show: [] };
}

/** Replaces what's chosen for a series, or adds it. */
export function withLines(each: SeriesLines[], option: SeriesOption, lines: SeriesLines): SeriesLines[] {
  const at = each.findIndex((other) => isFor(other, option));
  return at < 0 ? [...each, lines] : each.with(at, lines);
}

/**
 * Names the series and group that each choice is for. The first one falls back to
 * the chart's first series, since Analyze is always about something. The others
 * don't, since lines for a series that's gone aren't lines for another.
 */
export function settle(each: SeriesLines[], options: SeriesOption[]): SeriesLines[] {
  const settled = each.map((lines, i) => {
    const option = chosenSeries(options, lines);
    return option && (i === 0 || option.series === (lines.series ?? 0) && (lines.group === undefined || lines.group === option.group))
      ? { ...lines, series: option.series, group: option.group ?? undefined }
      : lines;
  });
  return settled.filter((lines, i) => settled.findIndex((other) => other.series === lines.series && other.group === lines.group) === i);
}

/**
 * What to ask the analysis. The panel and the chart both use it, so they always
 * agree. What a chart keeps is asked for exactly: if its group isn't in the
 * results, there's no answer, rather than one about another group.
 */
export function makeRequest(
  config: SeriesChartConfig,
  data: ChartData,
  { series, group, confidence, percentiles, leaveOutLast }: Choices,
  exactly = false,
): AnalysisRequest {
  const chosen = exactly ? { series, group } : chosenSeries(listSeries(config, data), { series, group });
  return {
    config,
    data,
    choices: { series: chosen?.series, group: chosen?.group ?? undefined, confidence, percentiles: percentiles ?? [], leaveOutLast },
  };
}
