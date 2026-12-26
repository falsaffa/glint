import { mix, parseColor, toHex, withContrast } from './colors';
import type {
  ResolvedAbTest,
  ResolvedDistribution,
  ResolvedFunnelChart,
  ResolvedPieChart,
  ResolvedScatterChart,
  ResolvedSeriesChart,
  ResolvedTreemap,
} from './resolve';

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
  /** For good and bad values. Configs name them, as "positive" and "negative". */
  positive: string;
  negative: string;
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
    positive: '#008a17',
    negative: '#ec4647',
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
    positive: '#0aac23',
    negative: '#eb6263',
  },
};

export type Mode = 'light' | 'dark';
export const modes: Mode[] = ['light', 'dark'];

/** The colors chosen for one mode, each as #rrggbb, or empty for Glint's own. */
export interface ColorSet {
  /** At least as many as Glint has. Glint has none for those past its own, so they're never empty. */
  palette: string[];
  positive: string;
  negative: string;
}

/** An organization's chart colors, which charts use unless they set their own. See docs/specs/012-chart-colors.md. */
export interface ChartColors {
  light: ColorSet;
  /** Null when Glint adjusts the light colors for dark mode. */
  dark: ColorSet | null;
}

export const glintSet: ColorSet = { palette: chartThemes.light.palette.map(() => ''), positive: '', negative: '' };
export const glintColors: ChartColors = { light: glintSet, dark: null };

/** Colors as the server sends them. Whatever it leaves out or leaves empty is Glint's own. */
interface SentColors {
  light?: Partial<ColorSet> | null;
  dark?: Partial<ColorSet> | null;
}

const setFrom = (set: Partial<ColorSet> | null | undefined): ColorSet => {
  if (!set) {
    return glintSet;
  }
  const palette = set.palette ?? [];
  return {
    palette: [...palette, ...glintSet.palette.slice(palette.length)],
    positive: set.positive ?? '',
    negative: set.negative ?? '',
  };
};

/** Reads the organization's colors from the server's answer. */
export function colorsFrom(colors: SentColors | null | undefined): ChartColors {
  return { light: setFrom(colors?.light), dark: colors?.dark ? setFrom(colors.dark) : null };
}

/** The least contrast an adjusted color has with the page. Glint's own colors all have at least this. */
export const leastContrast: Record<Mode, number> = { light: 2, dark: 3 };

const allOf = (set: ColorSet) => [...set.palette, set.positive, set.negative];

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
    return {
      ...base,
      palette: Array.from({ length: Math.max(base.palette.length, chosen.palette.length) }, (_, i) =>
        pick(chosen.palette[i] ?? '', base.palette[i] ?? base.extra),
      ),
      positive: pick(chosen.positive, base.positive),
      negative: pick(chosen.negative, base.negative),
    };
  };
  return { light: themeFor('light'), dark: themeFor('dark') };
}

/** Adds a color at the end, in each mode that has colors of its own. */
export function addColor(colors: ChartColors, color: string): ChartColors {
  const add = (set: ColorSet) => ({ ...set, palette: [...set.palette, color] });
  return { light: add(colors.light), dark: colors.dark && add(colors.dark) };
}

/** Removes a color. Those after it move up, in both modes, so that places keep matching. */
export function removeColor(colors: ChartColors, index: number): ChartColors {
  const remove = (set: ColorSet) => ({ ...set, palette: set.palette.filter((_, i) => i !== index) });
  return { light: remove(colors.light), dark: colors.dark && remove(colors.dark) };
}

/** Gives each mode its own colors, starting from those Glint adjusted, so nothing looks different yet. */
export function separateModes(colors: ChartColors): ChartColors {
  const themes = themesFor(colors);
  const drawn = (mode: Mode): ColorSet => ({
    palette: colors.light.palette.map((color, i) => (color === '' ? '' : themes[mode].palette[i]!)),
    positive: colors.light.positive && themes[mode].positive,
    negative: colors.light.negative && themes[mode].negative,
  });
  return { light: drawn('light'), dark: drawn('dark') };
}

/** A color from a config as a real one. It can name the positive and negative colors, which the theme has. */
export function configColor(color: string, theme: ChartTheme): string {
  const name = color.toLowerCase();
  return name === 'positive' || name === 'negative' ? theme[name] : color;
}

/** How much lighter than its series a line about it is, from 0 to 1. */
const lighter = 0.3;
/** The least contrast it keeps with the page. Some series' own colors have hardly more. */
const leastLineContrast = 1.9;

/** The color of a line about a series, such as its trend: the series' own, a little lighter, but never lost on the page. */
export function lighterColor(color: string, theme: ChartTheme): string {
  const parsed = parseColor(color);
  return parsed ? toHex(withContrast(mix(parsed, [255, 255, 255], lighter), parseColor(theme.surface)!, leastLineContrast)) : color;
}

/** The first color a config gives, or else the theme's own for that place. */
export function colorAt(i: number, own: string | null, colors: string[] | undefined, theme: ChartTheme): string {
  const chosen = own ?? colors?.[i];
  return chosen ? configColor(chosen, theme) : (theme.palette[i] ?? theme.extra);
}

/** The color of each series, in the order they're drawn. */
export function seriesColors(chart: ResolvedSeriesChart, theme: ChartTheme): string[] {
  return chart.series.map((series, i) => colorAt(i, series.color, chart.config.colors, theme));
}

/** The color of each slice. */
export function sliceColors(chart: ResolvedPieChart, theme: ChartTheme): string[] {
  return chart.slices.map((slice, i) => colorAt(i, slice.color, chart.config.colors, theme));
}

/** The color of each group of tiles. Without groups, there's one color for all. */
export function tileColors(chart: ResolvedTreemap, theme: ChartTheme): string[] {
  return chart.groups.map((group, i) => colorAt(i, group.color, chart.config.colors, theme));
}

/** The color of each stage: one color for all, since they're steps of one thing. */
export function stageColors(chart: ResolvedFunnelChart, theme: ChartTheme): string[] {
  return chart.stages.map((stage) => colorAt(0, stage.color ?? chart.config.color ?? null, undefined, theme));
}

/** The color of a distribution's bars: one for all, since they're parts of one thing. */
export function barColor(chart: ResolvedDistribution, theme: ChartTheme): string {
  return colorAt(0, chart.config.color ?? null, undefined, theme);
}

/** The color of each group in an A/B test: gray for control, so the variants stand out from it. */
export function abTestColors(chart: ResolvedAbTest, theme: ChartTheme): string[] {
  return chart.groups.map(({ color, result }, i) =>
    result === null ? (color ? configColor(color, theme) : theme.extra) : colorAt(i - 1, color, undefined, theme),
  );
}

/** The color of each group of points. */
export function groupColors(chart: ResolvedScatterChart, theme: ChartTheme): string[] {
  return chart.groups.map((group, i) => colorAt(i, group.color, chart.config.colors, theme));
}
