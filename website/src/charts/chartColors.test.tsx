import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';

import { ChartColorsProvider, useChartTheme, useHasOwnColors } from './ChartColorsProvider';
import { contrast, difference, parseColor, withContrast } from './colors';
import { colorWarnings } from './colorWarnings';
import { compileChart } from './compile';
import { validateConfig } from './validate';
import { resolveChart, type ChartData, type DrawnChart } from './resolve';
import { suggestColor } from './suggestColor';
import type { ChartConfig } from './config';
import { addColor, chartThemes, colorAt, configColor, glintColors, glintSet, modes, removeColor, separateModes, themesFor, type ChartColors, type ColorSet } from './theme';

const set = (...palette: string[]): ColorSet => ({
  ...glintSet,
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

describe('more than 8 colors', () => {
  const nine = addColor({ light: set(navy!), dark: null }, '#0b7285');

  test('are drawn in place of gray, which starts after the last', () => {
    expect(themesFor(nine).light.palette).toHaveLength(9);
    expect(colorAt(8, null, undefined, themesFor(nine).light)).toBe('#0b7285');
    expect(colorAt(9, null, undefined, themesFor(nine).light)).toBe(chartThemes.light.extra);

    const data = { columns: [{ name: 'k', type: 'text' }, { name: 'n', type: 'int4' }], rows: Array.from({ length: 10 }, (_, i) => [`s${i}`, '1']) };
    const pie: ChartConfig = { version: 1, type: 'pie', slices: { column: 'k' }, value: { column: 'n' } };
    const warnings = (count?: number) => {
      const chart = resolveChart(pie, data, count);
      return chart.ok ? chart.value.warnings : chart.problems;
    };
    expect(warnings()).toEqual([expect.stringMatching(/^2 slices beyond the first 8 are gray/)]);
    expect(warnings(9)).toEqual([expect.stringMatching(/^1 slice beyond the first 9 is gray/)]);
    expect(warnings(10)).toEqual([]);
  });

  test('stay in step between modes when added and removed', () => {
    const each = addColor(separateModes(nine), '#fedcba');
    expect(each.light.palette.slice(8)[1]).toBe('#fedcba');
    expect(each.dark!.palette).toHaveLength(10);
    const fewer = removeColor(each, 8);
    expect(fewer.light.palette[8]).toBe('#fedcba');
    expect(fewer.dark!.palette).toHaveLength(9);
  });

  test('start as colors that need no warning, for a good while', () => {
    let colors: ChartColors = glintColors;
    for (let i = 0; i < 12; i++) {
      const color = suggestColor(themesFor(colors));
      expect(colors.light.palette).not.toContain(color);
      colors = addColor(colors, color);
    }
    expect(colorWarnings(colors)).toEqual([]);
    expect(themesFor(colors).dark.palette.slice(8)).toEqual(colors.light.palette.slice(8));
  });
});

describe('positive and negative', () => {
  const colors: ChartColors = { light: { ...glintSet, positive: '#1971c2', negative: '#d9480f' }, dark: null };
  const theme = themesFor(colors).light;
  const data: ChartData = {
    columns: [
      { name: 'k', type: 'text' },
      { name: 'n', type: 'int4' },
    ],
    rows: [
      ['a', '1'],
      ['b', '2'],
    ],
  };
  const drawn = (config: unknown) => {
    const checked = validateConfig(config);
    const resolved = checked.ok ? resolveChart(checked.value, data) : checked;
    if (!resolved.ok) {
      throw new Error(JSON.stringify(resolved.problems));
    }
    return JSON.stringify(compileChart(resolved.value as DrawnChart, theme));
  };

  test('are Glint’s green and red until an organization chooses', () => {
    expect([chartThemes.light.positive, chartThemes.light.negative]).toEqual([
      chartThemes.light.palette[5],
      chartThemes.light.palette[7],
    ]);
    expect([chartThemes.dark.positive, chartThemes.dark.negative]).toEqual([
      chartThemes.dark.palette[5],
      chartThemes.dark.palette[7],
    ]);
    expect(theme.positive).toBe('#1971c2');
    expect(configColor('Negative', theme)).toBe('#d9480f');
    expect(configColor('teal', theme)).toBe('teal');
  });

  test.each([
    ['a series', { type: 'series', x: { column: 'k' }, series: [{ type: 'bar', column: 'n', color: 'positive' }] }],
    ['the colors in order', { type: 'series', x: { column: 'k' }, series: [{ type: 'line', column: 'n' }], colors: ['positive'] }],
    [
      'a split value',
      { type: 'series', x: { column: 'k' }, series: [{ type: 'bar', column: 'n', splitBy: { column: 'k', colors: { a: 'positive' } } }] },
    ],
    [
      'a reference line',
      { type: 'series', x: { column: 'k' }, series: [{ type: 'bar', column: 'n' }], referenceLines: [{ value: 1, color: 'positive' }] },
    ],
    ['a slice', { type: 'pie', slices: { column: 'k', colors: { a: 'positive' } }, value: { column: 'n' } }],
    ['every tile', { type: 'treemap', tiles: { column: 'k' }, value: { column: 'n' }, color: 'positive' }],
    [
      'a group of tiles',
      { type: 'treemap', tiles: { column: 'k' }, value: { column: 'n' }, groupBy: { column: 'k', colors: { a: 'positive' } } },
    ],
    ['every stage', { type: 'funnel', stages: { column: 'k' }, value: { column: 'n' }, color: 'positive' }],
    ['one stage', { type: 'funnel', stages: { column: 'k', colors: { a: 'positive' } }, value: { column: 'n' } }],
    ['every point', { type: 'scatter', x: { column: 'n' }, y: { column: 'n' }, color: 'positive' }],
    ['a group', { type: 'scatter', x: { column: 'n' }, y: { column: 'n' }, colorBy: { column: 'k', colors: { a: 'positive' } } }],
  ])('can color %s, and never reach ECharts as names', (_, config) => {
    const option = drawn({ version: 1, ...config });
    expect(option).toContain('#1971c2');
    expect(option).not.toContain('positive');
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

  test('compare positive and negative with each other', () => {
    const warnings = colorWarnings({ light: { ...glintSet, positive: '#74b816', negative: '#fd7e14' }, dark: null });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^Positive and negative look alike to some people .*Blue and orange are easier/);
    expect(colorWarnings({ light: { ...glintSet, positive: '#1971c2', negative: '#e8590c' }, dark: null })).toEqual([]);
    expect(colorWarnings({ light: glintSet, dark: { ...glintSet, positive: '#12355b' } })).toContain(
      'Positive is hard to see in dark mode.',
    );
  });

  test('say what’s hard to see only when Glint doesn’t adjust it', () => {
    const hard = (colors: ChartColors) => colorWarnings(colors).filter((warning) => warning.includes('hard to see'));
    expect(hard({ light: set(navy!), dark: null })).toEqual([]);
    expect(hard({ light: set(navy!), dark: set(navy!) })).toEqual(['Color 1 is hard to see in dark mode.']);
    expect(hard({ light: set(paleYellow!), dark: set(paleYellow!) })).toEqual(['Color 1 is hard to see in light mode.']);
  });
});
