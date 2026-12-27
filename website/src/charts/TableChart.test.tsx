import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';

import { Chart } from './Chart';
import { contrast, parseColor, readableText, toCss } from './colors';
import type { ChartConfig } from './config';
import type { ChartData, TableCell } from './resolve';
import { cellStyle } from './TableChart';
import { chartThemes } from './theme';

const table: ChartConfig = { version: 1, type: 'table' };

function show(config: ChartConfig, data: ChartData) {
  return render(
    <MantineProvider env="test">
      <Chart config={config} data={data} />
    </MantineProvider>,
  );
}

const rows = (n: number) => Array.from({ length: n }, (_, i) => [`row ${i + 1}`, String(n - i)]);
const data = (...values: (string | null)[][]) => ({
  columns: [
    { name: 'name', type: 'text' },
    { name: 'n', type: 'int8' },
  ],
  rows: values,
});
const column = (index: number) =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[index]!.textContent);

describe('the table', () => {
  test('shows the rows as text, with empty values as null', () => {
    show({ ...table, title: { text: 'People' } }, data(['<img src=x onerror=alert(1)>', null]));
    const grid = screen.getByRole('table', { name: 'People' });
    expect(grid.querySelector('img')).toBeNull();
    expect(column(0)).toEqual(['<img src=x onerror=alert(1)>']);
    expect(column(1)).toEqual(['null']);
  });

  test('keeps the row of totals last, on every page and however it is sorted', () => {
    show({ ...table, rowsPerPage: 25 }, { ...data(...rows(30)), totals: ['', '465'] });
    const last = () => screen.getAllByRole('row').slice(-2).map((row) => row.textContent);
    expect(last()).toEqual(['Totals', '465']);
    expect(screen.getByText('Rows 1–25 of 30')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sort by n' }));
    expect(screen.getAllByRole('cell')[1]!.textContent).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    expect(last()).toEqual(['Totals', '465']);
  });

  test('sorts by a heading, and back the other way, without changing the chart', () => {
    show(table, data(['b', '10'], ['a', '9'], ['c', '100']));
    const heading = screen.getByRole('button', { name: 'Sort by n' });
    fireEvent.click(heading);
    expect(column(1)).toEqual(['9', '10', '100']);
    expect(screen.getAllByRole('columnheader')[1]!.getAttribute('aria-sort')).toBe('ascending');
    fireEvent.click(heading);
    expect(column(1)).toEqual(['100', '10', '9']);
    fireEvent.click(screen.getByRole('button', { name: 'Sort by name' }));
    expect(column(0)).toEqual(['a', 'b', 'c']);
  });

  test('starts in the sort the config chooses', () => {
    show({ ...table, sort: { column: 'name', direction: 'descending' } }, data(['b', '1'], ['a', '2'], ['c', '3']));
    expect(column(0)).toEqual(['c', 'b', 'a']);
  });

  test('shows 50 rows to a page unless asked', () => {
    show(table, data(...rows(120)));
    expect(column(0)).toHaveLength(50);
    expect(screen.getByText('Rows 1–50 of 120')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '3' }));
    expect(column(0)).toEqual(
      rows(120)
        .slice(100)
        .map(([name]) => name),
    );
  });

  test('can show every row on one page', () => {
    show({ ...table, rowsPerPage: 'all' }, data(...rows(120)));
    expect(column(0)).toHaveLength(120);
    expect(screen.queryByText(/^Rows /)).toBeNull();
  });

  test('explains a table it cannot draw', () => {
    show({ ...table, columns: [{ column: 'nope' }] }, data(['a', '1']));
    expect(screen.getByText(/has no column named "nope"/)).toBeTruthy();
  });
});

describe('the matrix', () => {
  test('shows its headings, cells, and totals as text', () => {
    show(
      {
        version: 1,
        type: 'matrix',
        title: { text: 'Grid' },
        rows: { column: 'name' },
        columns: { column: 'n' },
        value: { column: 'n' },
        summary: 'count',
        totals: true,
      },
      data(['<b>x</b>', '1'], ['<b>x</b>', '2'], [null, '2']),
    );
    const grid = screen.getByRole('table', { name: 'Grid' });
    expect(grid.querySelector('b')).toBeNull();
    expect(screen.getByRole('columnheader', { name: /Count of n/ })).toBeTruthy();
    const lines = screen.getAllByRole('row').map((row) => [...row.children].map((cell) => cell.textContent));
    expect(lines).toEqual([
      ['Count of nname by n', '1', '2', 'Count'],
      ['<b>x</b>', '1', '1', '2'],
      ['null', '', '1', '1'],
      ['Count', '1', '2', '3'],
    ]);
  });
});

describe('cell colors', () => {
  const cell = (settings: Partial<TableCell>): TableCell => ({
    text: '1',
    key: 1,
    background: null,
    color: null,
    shade: null,
    ...settings,
  });

  test('choose readable text on a rule background, unless the rule says', () => {
    expect(cellStyle(cell({ background: '#111111' }), null, chartThemes.light)).toEqual({
      background: '#111111',
      color: '#ffffff',
    });
    expect(cellStyle(cell({ background: 'rgb(255, 240, 0)' }), null, chartThemes.light)?.color).toBe('#000000');
    expect(cellStyle(cell({ background: '#111111', color: 'red' }), null, chartThemes.light)?.color).toBe('red');
    expect(cellStyle(cell({ color: 'red' }), null, chartThemes.light)).toEqual({ background: undefined, color: 'red' });
  });

  test('can be the positive and negative ones, which are readable as text', () => {
    for (const theme of [chartThemes.light, chartThemes.dark]) {
      expect(cellStyle(cell({ background: 'negative' }), null, theme)?.background).toBe(theme.negative);
      expect(cellStyle(cell({ shade: 1 }), 'positive', theme)?.background).toBe(toCss(parseColor(theme.positive)!));
      const text = cellStyle(cell({ color: 'negative' }), null, theme)!.color as string;
      expect(contrast(parseColor(text)!, parseColor(theme.surface)!)).toBeGreaterThanOrEqual(4.5);
      const both = cellStyle(cell({ background: '#ffe3e3', color: 'negative' }), null, theme)!.color as string;
      expect(contrast(parseColor(both)!, parseColor('#ffe3e3')!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('shade in the color of the side a value is on', () => {
    const theme = chartThemes.light;
    expect(cellStyle(cell({ shade: 1, shadeColor: 'negative' }), null, theme)?.background).toBe(
      toCss(parseColor(theme.negative)!),
    );
  });

  test('shade from nearly the surface to the full color', () => {
    const { palette, surface } = chartThemes.dark;
    const full = parseColor(palette[0]!)!;
    expect(cellStyle(cell({ shade: 1 }), null, chartThemes.dark)?.background).toBe(`rgb(${full.join(', ')})`);
    const faint = parseColor(cellStyle(cell({ shade: 0 }), null, chartThemes.dark)!.background as string)!;
    const base = parseColor(surface)!;
    expect(Math.max(...faint.map((channel, i) => Math.abs(channel - base[i]!)))).toBeLessThan(30);
    expect(cellStyle(cell({}), null, chartThemes.dark)).toBeUndefined();
  });

  test('read short and long hex, and rgb()', () => {
    expect(parseColor('#fff')).toEqual([255, 255, 255]);
    expect(parseColor('#257de0')).toEqual([37, 125, 224]);
    expect(parseColor('rgba(1, 2, 3, 0.5)')).toEqual([1, 2, 3]);
    expect(readableText([255, 255, 255])).toBe('#000000');
  });
});
