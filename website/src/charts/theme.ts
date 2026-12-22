import { parseColor, toHex, withContrast } from './colors';
import type { ResolvedFunnelChart, ResolvedPieChart, ResolvedScatterChart, ResolvedSeriesChart } from './resolve';

export interface ChartTheme {
  surface: string;
  text: string;
  mutedText: string;
  gridLine: string;
  axisLine: string;
  /**
   * In a fixed order that keeps neighbors distinct for people with color
   * blindness. It starts with Glint's own violet: see docs/design-system/color.md.
   */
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
    // violet (Glint 6), orange, aqua, yellow, pink, green, sky, red
    palette: ['#7a45e0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#0a9bc4', '#ec4647'],
    extra: '#9c9c9c',
  },
  dark: {
    surface: '#242424',
    text: '#efefef',
    mutedText: '#a8a8a8',
    gridLine: '#383838',
    axisLine: '#555555',
    // The same hues, stepped for the dark surface. Violet is Glint 4.
    palette: ['#9669ea', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#1aa6d0', '#eb6263'],
    extra: '#8a8a8a',
  },
};

export type Mode = 'light' | 'dark';
export const modes: Mode[] = ['light', 'dark'];

/** The colors chosen for one mode, each as #rrggbb, or empty for Glint's own. */
export interface ColorSet {
  palette: string[];
}

/** An organization's chart colors, which charts use unless they set their own. See docs/specs/012-chart-colors.md. */
export interface ChartColors {
  light: ColorSet;
  /** Null when Glint adjusts the light colors for dark mode. */
  dark: ColorSet | null;
}

export const glintSet: ColorSet = { palette: chartThemes.light.palette.map(() => '') };
export const glintColors: ChartColors = { light: glintSet, dark: null };

/** The least contrast an adjusted color has with the page. Glint's own colors all have at least this. */
export const leastContrast: Record<Mode, number> = { light: 2, dark: 3 };

const allOf = (set: ColorSet) => set.palette;

/** Whether an organization has chosen any color of its own. */
export function isCustomized({ light, dark }: ChartColors): boolean {
  return [...allOf(light), ...(dark ? allOf(dark) : [])].some((color) => color !== '');
}

/** The chart theme for each mode, with an organization's colors in place of Glint's. */
export function themesFor(colors: ChartColors): Record<Mode, ChartTheme> {
  const themeFor = (mode: Mode): ChartTheme => {
    const base = chartThemes[mode];
    const chosen = colors[mode] ?? colors.light;
    const pick = (color: string, own: string) => {
      const parsed = color === '' ? null : parseColor(color);
      if (!parsed) {
        return own;
      }
      // Colors chosen for each mode are used exactly.
      return colors.dark ? color : toHex(withContrast(parsed, parseColor(base.surface)!, leastContrast[mode]));
    };
    return { ...base, palette: base.palette.map((own, i) => pick(chosen.palette[i] ?? '', own)) };
  };
  return { light: themeFor('light'), dark: themeFor('dark') };
}

/** Gives each mode its own colors, starting from those Glint adjusted, so nothing looks different yet. */
export function separateModes(colors: ChartColors): ChartColors {
  const themes = themesFor(colors);
  const drawn = (mode: Mode): ColorSet => ({
    palette: colors.light.palette.map((color, i) => (color === '' ? '' : themes[mode].palette[i]!)),
  });
  return { light: drawn('light'), dark: drawn('dark') };
}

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
