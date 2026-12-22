import { useComputedColorScheme } from '@mantine/core';
import { createContext, useContext, useMemo, type ReactNode } from 'react';

import { chartThemes, isCustomized, themesFor, type ChartColors, type ChartTheme } from './theme';

/** Without a provider, as in the public playgrounds, charts have Glint's own colors. */
const ChartThemes = createContext({ themes: chartThemes, customized: false });

/** Draws the charts inside it in an organization's colors. */
export function ChartColorsProvider({ colors, children }: { colors: ChartColors; children: ReactNode }) {
  const value = useMemo(() => ({ themes: themesFor(colors), customized: isCustomized(colors) }), [colors]);
  return <ChartThemes value={value}>{children}</ChartThemes>;
}

/** The chart theme for the current light or dark mode. */
export function useChartTheme(): ChartTheme {
  const { themes } = useContext(ChartThemes);
  return themes[useComputedColorScheme('light')];
}

/** Whether the default chart colors are the organization's, rather than Glint's. */
export function useHasOwnColors(): boolean {
  return useContext(ChartThemes).customized;
}
