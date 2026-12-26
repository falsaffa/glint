import type { ChartConfig, SeriesChartConfig } from '../config';
import { allSeries, eachSeries, firstSettings, type AnalyzeSettings, type SeriesLines } from './analysis';

/*
 * Lines kept on a chart are in its config, so they show wherever it does.
 * Otherwise, what's chosen under Analyze is only for whoever is looking.
 */

/** The settings that a chart keeps, or null if it keeps none. */
export function keptSettings(config: ChartConfig): AnalyzeSettings | null {
  return config.type === 'series' ? (config.analysis ?? null) : null;
}

/** Keeps the settings on a chart, or with null, keeps nothing. Whatever is at its default is left out. */
export function withKept(config: SeriesChartConfig, settings: AnalyzeSettings | null): SeriesChartConfig {
  const next = { ...config };
  delete next.analysis;
  if (settings) {
    const { others, ...first } = allSeries(eachSeries(settings), settings.leaveOutLast);
    next.analysis = {
      ...tidy(first),
      ...(settings.leaveOutLast && { leaveOutLast: true }),
      ...(others && { others: others.map(tidy) }),
    };
  }
  return next;
}

const tidy = ({ series = 0, group, confidence, percentiles = [], show, styles }: SeriesLines) => ({
  series,
  ...(group !== undefined && { group }),
  ...(confidence && confidence !== 95 && { confidence }),
  ...(percentiles.length > 0 && { percentiles }),
  show,
  ...(styles && { styles }),
});

/** What Analyze starts from, or has been changed to. Someone who can't change the chart can still try other lines. */
export function analyzeSettings(config: ChartConfig, chosen: AnalyzeSettings | null, canKeep: boolean): AnalyzeSettings {
  const saved = keptSettings(config);
  return (canKeep ? (saved ?? chosen) : (chosen ?? saved)) ?? firstSettings;
}

/** What Analyze shows and how it changes, for someone who may change the chart or not. */
export function analyzeControls(
  config: ChartConfig,
  chosen: AnalyzeSettings | null,
  setChosen: (settings: AnalyzeSettings) => void,
  setConfig: ((config: ChartConfig) => void) | null,
) {
  const saved = keptSettings(config);
  if (!setConfig || config.type !== 'series') {
    return { settings: analyzeSettings(config, chosen, false), onChange: setChosen, keep: null };
  }
  return {
    settings: analyzeSettings(config, chosen, true),
    onChange: (next: AnalyzeSettings) => (saved ? setConfig(withKept(config, next)) : setChosen(next)),
    keep: {
      on: saved !== null,
      onChange: (on: boolean, current: AnalyzeSettings) => {
        // Turned off, the lines stay for as long as Analyze is open.
        setChosen(current);
        setConfig(withKept(config, on ? current : null));
      },
    },
  };
}
