import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';

import { ChartColorsProvider, useChartTheme, useHasOwnColors } from './ChartColorsProvider';
import { contrast, difference, parseColor, withContrast } from './colors';
import { colorWarnings } from './colorWarnings';
import { chartThemes, glintColors, modes, separateModes, themesFor, type ChartColors, type ColorSet } from './theme';

const set = (...palette: string[]): ColorSet => ({
  palette: [...palette, ...Array<string>(8 - palette.length).fill('')],
});
const on = (color: string, surface: string) => contrast(parseColor(color)!, parseColor(surface)!);
const [navy, paleYellow] = ['#12355b', '#fff3b0'];

describe('an organization’s colors', () => {
  test('take the place of Glint’s, one by one', () => {
    expect(themesFor(glintColors)).toEqual(chartThemes);
    const { light } = themesFor({ light: set('#0b7285', '', '#c2255c'), dark: null });
    expect(light.palette).toEqual(['#0b7285', chartThemes.light.palette[1], '#c2255c', ...chartThemes.light.palette.slice(3)]);
    expect(light.surface).toBe(chartThemes.light.surface);
  });

  test('are adjusted only in a mode where they’re hard to see, and just enough', () => {
    const { light, dark } = themesFor({ light: set(navy!, paleYellow!), dark: null });
    expect(light.palette[0]).toBe(navy);
    expect(dark.palette[1]).toBe(paleYellow);
    for (const [color, surface, least] of [
      [dark.palette[0]!, dark.surface, 3],
      [light.palette[1]!, light.surface, 2],
    ] as const) {
      expect(on(color, surface)).toBeGreaterThanOrEqual(least);
      expect(on(color, surface)).toBeLessThan(least + 0.15);
    }
    // A lighter navy is still blue, and a darker yellow still yellow.
    const [r, g, b] = parseColor(dark.palette[0]!)!;
    expect(b > g && g > r).toBe(true);
    const yellow = parseColor(light.palette[1]!)!;
    expect(yellow[0] > yellow[1] && yellow[1] > yellow[2]).toBe(true);
  });

  test('can always be adjusted, even black and white', () => {
    for (const mode of modes) {
      const surface = parseColor(chartThemes[mode].surface)!;
      for (const color of ['#000000', '#ffffff', '#0000ff', '#ffff00', '#242424']) {
        expect(contrast(withContrast(parseColor(color)!, surface, 4.5), surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test('are used exactly when each mode has its own', () => {
    const colors: ChartColors = { light: set(paleYellow!), dark: set(navy!) };
    expect(themesFor(colors).light.palette[0]).toBe(paleYellow);
    expect(themesFor(colors).dark.palette[0]).toBe(navy);
    // One that isn't chosen is that mode's own from Glint, not the other mode's.
    expect(themesFor({ light: set(navy!), dark: set() }).dark.palette[0]).toBe(chartThemes.dark.palette[0]);
  });

  test('look the same just after giving each mode its own', () => {
    const before: ChartColors = { light: set(navy!, paleYellow!), dark: null };
    const after = separateModes(before);
    expect(themesFor(after)).toEqual(themesFor(before));
    expect(after.dark!.palette.slice(2)).toEqual(Array(6).fill(''));
  });

  test('reach charts through the provider, and Glint’s are used without one', () => {
    const Show = () => <p>{`${useChartTheme().palette[0]} ${useHasOwnColors()}`}</p>;
    render(
      <MantineProvider env="test">
        <Show />
        <ChartColorsProvider colors={{ light: set(navy!), dark: null }}>
          <Show />
        </ChartColorsProvider>
      </MantineProvider>,
    );
    expect(screen.getByText(`${chartThemes.light.palette[0]} false`)).toBeTruthy();
    expect(screen.getByText(`${navy} true`)).toBeTruthy();
  });
});

describe('warnings', () => {
  test('there are none about Glint’s own colors', () => {
    expect(colorWarnings(glintColors)).toEqual([]);
    expect(colorWarnings({ light: set(), dark: set() })).toEqual([]);
    // Its neighbors are apart enough even if they were judged.
    for (const mode of modes) {
      const palette = chartThemes[mode].palette.map((color) => parseColor(color)!);
      palette.slice(1).forEach((color, i) => {
        const { typical, colorBlind } = difference(palette[i]!, color);
        expect(typical).toBeGreaterThanOrEqual(15);
        expect(colorBlind).toBeGreaterThanOrEqual(8);
      });
    }
  });

  test('say which colors look alike, to whom, and where', () => {
    expect(colorWarnings({ light: set('#1c7ed6', '#1c7ed6'), dark: null })).toEqual(['Colors 1 and 2 look alike.']);
    expect(colorWarnings({ light: set('', '', '', '', '', '#228be6', '#6b8e23', '#c0702a'), dark: null })).toEqual([
      'Colors 7 and 8 look alike to some people with color blindness.',
    ]);
    // Next to one of Glint's own.
    expect(colorWarnings({ light: set('#f47230'), dark: set() })).toEqual(['Colors 1 and 2 look alike in light mode.']);
  });

  test('say what’s hard to see only when Glint doesn’t adjust it', () => {
    const hard = (colors: ChartColors) => colorWarnings(colors).filter((warning) => warning.includes('hard to see'));
    expect(hard({ light: set(navy!), dark: null })).toEqual([]);
    expect(hard({ light: set(navy!), dark: set(navy!) })).toEqual(['Color 1 is hard to see in dark mode.']);
    expect(hard({ light: set(paleYellow!), dark: set(paleYellow!) })).toEqual(['Color 1 is hard to see in light mode.']);
  });
});
