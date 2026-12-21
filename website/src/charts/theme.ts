import type { ResolvedFunnelChart, ResolvedPieChart, ResolvedScatterChart, ResolvedSeriesChart } from './resolve';

export interface ChartTheme {
  surface: string;
  text: string;
  mutedText: string;
  gridLine: string;
  axisLine: string;
  /** In a fixed order that keeps neighbors distinct for people with color blindness. */
  palette: string[];
  /** For series beyond the palette. Repeating colors would make two series look like one. */
  extra: string;
}

export const chartThemes: Record<'light' | 'dark', ChartTheme> = {
  light: {
    surface: '#ffffff',
    text: '#191919',
    mutedText: '#666666',
    gridLine: '#e7e7e7',
    axisLine: '#c2c2c2',
    palette: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'],
    extra: '#9c9c9c',
  },
  dark: {
    surface: '#242424',
    text: '#efefef',
    mutedText: '#a8a8a8',
    gridLine: '#383838',
    axisLine: '#555555',
    palette: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'],
    extra: '#8a8a8a',
  },
};

/** The color of each series, in the order they're drawn. */
export function seriesColors(chart: ResolvedSeriesChart, theme: ChartTheme): string[] {
  return chart.series.map((series, i) => series.color ?? chart.config.colors?.[i] ?? theme.palette[i] ?? theme.extra);
}

/** The color of each slice. */
export function sliceColors(chart: ResolvedPieChart, theme: ChartTheme): string[] {
  return chart.slices.map((slice, i) => slice.color ?? chart.config.colors?.[i] ?? theme.palette[i] ?? theme.extra);
}

/** The color of each stage: one color for all, since they're steps of one thing. */
export function stageColors(chart: ResolvedFunnelChart, theme: ChartTheme): string[] {
  return chart.stages.map((stage) => stage.color ?? chart.config.color ?? theme.palette[0]!);
}

/** The color of each group of points. */
export function groupColors(chart: ResolvedScatterChart, theme: ChartTheme): string[] {
  return chart.groups.map((group, i) => group.color ?? chart.config.colors?.[i] ?? theme.palette[i] ?? theme.extra);
}
