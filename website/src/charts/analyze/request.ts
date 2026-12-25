import type { SeriesChartConfig } from '../config';
import { resolveChart, type ChartData } from '../resolve';
import type { AnalysisRequest, Choices } from './analysis';

export interface SeriesOption {
  value: string;
  /** The name the chart draws it with. */
  label: string;
  series: number;
  group: string | null;
}

const optionKey = (series: number, group: string | null) => JSON.stringify([series, group]);

/** The chart's series, each group of a split one apart. */
export function listSeries(config: SeriesChartConfig, data: ChartData): SeriesOption[] {
  const resolved = resolveChart(config, data);
  if (!resolved.ok || resolved.value.type !== 'series') {
    return [];
  }
  const listed = resolved.value.series.map(({ name, config: own, group }) => {
    const series = config.series.indexOf(own);
    return { value: optionKey(series, group), label: name, series, group };
  });
  // The text "null" and NULL are the same group to the analysis.
  return listed.filter(({ value }, i) => listed.findIndex((other) => other.value === value) === i);
}

/** The chosen series, or the first if the chart has changed and it's gone. */
export function chosenSeries(options: SeriesOption[], { series, group }: Choices): SeriesOption | undefined {
  // Without a group, a split series starts with its first.
  return options.find((option) => option.series === (series ?? 0) && (group === undefined || option.group === group)) ?? options[0];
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
