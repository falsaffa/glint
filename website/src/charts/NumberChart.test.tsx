import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';

import { compileSparkline } from './compile';
import type { NumberChartConfig } from './config';
import { fitNumber, fitWithLine, NumberChart } from './NumberChart';
import { comparisonLine, describeHistory, describeNumber } from './numberWords';
import { chartThemes } from './theme';
import { historyTooltipContent } from './tooltip';
import { resolveChart, stepBetween, type ChartData, type ResolvedNumberChart } from './resolve';
import { formatPath, validateConfig } from './validate';

const months = (...rows: (string | null)[][]): ChartData => ({
  columns: [
    { name: 'month', type: 'date' },
    { name: 'revenue', type: 'numeric' },
    { name: 'target', type: 'numeric' },
  ],
  rows,
});
const year = months(
  ['2026-03-01', '1240', '1200'],
  ['2026-01-01', '860', '900'],
  ['2026-02-01', '1100', '1000'],
);
const plain: NumberChartConfig = { version: 1, type: 'number', value: { column: 'revenue' } };
const over: NumberChartConfig = { ...plain, over: { column: 'month' } };
const previous: NumberChartConfig = { ...over, compare: { with: 'previous' } };

function resolved(config: NumberChartConfig, data: ChartData): ResolvedNumberChart {
  const chart = resolveChart(config, data);
  if (!chart.ok) {
    throw new Error(chart.problems.map(({ message }) => message).join(' '));
  }
  return chart.value as ResolvedNumberChart;
}
const problems = (config: NumberChartConfig, data: ChartData) => {
  const chart = resolveChart(config, data);
  return chart.ok ? [] : chart.problems.map(({ path, message }) => (path.length > 0 ? `${formatPath(path)}: ${message}` : message));
};
/** What's written below the number. */
const line = (config: NumberChartConfig, data: ChartData = year) => {
  const written = comparisonLine(resolved(config, data));
  return written && [written.arrow, written.words].filter(Boolean).join(' ');
};

describe('a number chart', () => {
  test('shows the first row without an over column, with no warning', () => {
    const chart = resolved(plain, year);
    expect([chart.text, chart.value, chart.place, chart.comparison, chart.warnings]).toEqual(['1,240', 1240, null, null, []]);
  });

  test('shows the latest row with an over column, in order of time', () => {
    const chart = resolved(over, year);
    expect([chart.text, chart.place, chart.warnings]).toEqual(['1,240', 'Mar 2026', []]);
    const reversed = resolved(over, { ...year, rows: [...year.rows].reverse() });
    expect(reversed.text).toBe('1,240');
  });

  test('puts numbers in order, and keeps the order of text', () => {
    const data = (type: string, ...rows: string[][]): ChartData => ({
      columns: [
        { name: 'month', type },
        { name: 'revenue', type: 'int8' },
      ],
      rows,
    });
    expect(resolved(previous, data('int4', ['10', '5'], ['9', '4'], ['2', '1'])).text).toBe('5');
    const text = resolved(previous, data('text', ['March', '5'], ['January', '4'], ['February', '1']));
    expect([text.text, text.place, text.comparison?.label]).toEqual(['1', 'February', 'the previous record']);
  });

  test('can’t show two rows for one place', () => {
    const repeated = months(['2026-01-01', '1', null], ['2026-01-01', '2', null]);
    expect(problems(over, repeated)).toEqual([
      'over.column: "month" has several rows for "Jan 2026", but a number chart can only show one for each. Add up the rows in the SQL with GROUP BY.',
    ]);
  });

  test('says why it can’t be drawn', () => {
    expect(problems(plain, months())).toEqual(['There are no rows to draw.']);
    expect(problems(plain, months(['2026-01-01', 'lots', null]))).toEqual([
      'value.column: "revenue" contains "lots", which isn\'t a number.',
    ]);
    expect(problems({ ...plain, value: { column: 'sales' } }, year)).toEqual([
      'value.column: The result has no column named "sales". It has: month, revenue, target.',
    ]);
  });

  test('warns about rows that can’t be put in order', () => {
    const chart = resolved(over, months(['2026-01-01', '1', null], [null, '2', null]));
    expect([chart.text, chart.warnings]).toEqual([
      '1',
      ['1 row without a value in "month" can\'t be put in order, so it’s left out.'],
    ]);
  });

  test('shows NULL as no value, never 0', () => {
    const chart = resolved(previous, months(['2026-01-01', '5', null], ['2026-02-01', null, null]));
    expect([chart.text, chart.value, chart.comparison?.change]).toEqual([null, null, null]);
    expect(describeNumber(chart)).toBe('No value, compared with 5 the previous month.');
    expect(line(previous, months(['2026-01-01', null, null], ['2026-02-01', '5', null]))).toBe('No value to compare with');
  });

  test('uses its format', () => {
    const chart = resolved({ ...plain, value: { column: 'revenue', format: { type: 'currency', currency: 'USD' } } }, year);
    expect(chart.text).toBe('$1,240.00');
  });
});

describe('the comparison', () => {
  test('is the previous value, by its step in time unless it has a label', () => {
    expect(line(previous)).toBe('▲ 12.7% from 1,100 the previous month');
    expect(line({ ...previous, compare: { with: 'previous', label: 'last month' } })).toBe('▲ 12.7% from 1,100 last month');
    expect(line(previous, months(['2026-01-01', '5', null]))).toBe('No value to compare with');
  });

  test('names the step from the previous row by the calendar, or else calls it the previous record', () => {
    const step = (from: string, to: string) => stepBetween(Date.parse(from), Date.parse(to));
    expect([
      step('2026-01-01T10:00Z', '2026-01-01T11:00Z'),
      step('2026-01-31Z', '2026-02-01Z'),
      step('2026-12-07Z', '2026-12-14Z'),
      step('2026-12-01Z', '2027-01-01Z'),
      step('2026-01-01Z', '2026-04-01Z'),
      step('2025-01-01Z', '2026-01-01Z'),
    ]).toEqual(['hour', 'day', 'week', 'month', 'quarter', 'year']);
    // A missing month, or times of day, are steps of no name.
    expect([step('2026-01-01Z', '2026-03-01Z'), step('2026-01-01T10:00Z', '2026-01-01T10:30Z')]).toEqual(['record', 'record']);
    const days = months(['2026-12-13', '1537', null], ['2026-12-14', '2321', null]);
    expect(line(previous, days)).toBe('▲ 51% from 1,537 the previous day');
  });

  test('or another column, by its name unless it has a label', () => {
    const target: NumberChartConfig = { ...plain, compare: { with: 'column', column: 'target' } };
    expect(line(target)).toBe('▲ 3.3% from 1,200 target');
    expect(line({ ...target, compare: { ...target.compare!, label: 'the target' } })).toBe('▲ 3.3% from 1,200 the target');
  });

  test('shows the percentage, the difference, or both', () => {
    const shows = (show: 'percent' | 'difference' | 'both') =>
      line({ ...previous, compare: { with: 'previous', label: 'last month', show } });
    expect(shows('percent')).toBe('▲ 12.7% from 1,100 last month');
    expect(shows('difference')).toBe('▲ +140 from 1,100 last month');
    expect(shows('both')).toBe('▲ +140 (12.7%) from 1,100 last month');
    const down = months(['2026-01-01', '1100', null], ['2026-02-01', '990.5', null]);
    expect(line({ ...previous, compare: { with: 'previous', show: 'both' } }, down)).toBe(
      '▼ −109.5 (10%) from 1,100 the previous month',
    );
  });

  test('says when nothing changed', () => {
    const same = months(['2026-01-01', '5', null], ['2026-02-01', '5.0', null]);
    expect(line(previous, same)).toBe('Same as the previous month');
    expect(resolved({ ...previous, compare: { with: 'previous', good: 'up' } }, same).comparison?.change?.tone).toBeNull();
  });

  test('has no percentage from 0 or below, which would mislead', () => {
    const from = (before: string) => line(previous, months(['2026-01-01', before, null], ['2026-02-01', '30', null]));
    expect(from('0')).toBe('▲ +30 from 0 the previous month');
    expect(from('-10')).toBe('▲ +40 from -10 the previous month');
  });

  test('has a green arrow up and a red one down, unless the colors are reversed', () => {
    const tone = (good?: 'up' | 'down' | 'neither', data = year) =>
      resolved({ ...previous, compare: { with: 'previous', ...(good && { good }) } }, data).comparison?.change?.tone;
    const fell = months(['2026-01-01', '5', null], ['2026-02-01', '4', null]);
    expect([tone(), tone('neither'), tone('up'), tone('down')]).toEqual(['positive', null, 'positive', 'negative']);
    expect([tone('up', fell), tone('down', fell)]).toEqual(['negative', 'positive']);
  });

  test('is in the value’s format, and a percentage’s difference is in points', () => {
    const rates = months(['2026-01-01', '0.232', null], ['2026-02-01', '0.253', null]);
    const percent: NumberChartConfig = {
      ...previous,
      value: { column: 'revenue', format: { type: 'percent', decimals: 1 } },
      compare: { with: 'previous', show: 'difference' },
    };
    expect(line(percent, rates)).toBe('▲ +2.1 pts from 23.2% the previous month');
    const money: NumberChartConfig = {
      ...previous,
      value: { column: 'revenue', format: { type: 'currency', currency: 'USD', decimals: 0 } },
      compare: { with: 'previous', show: 'both', label: 'last month' },
    };
    expect(line(money)).toBe('▲ +$140 (12.7%) from $1,100 last month');
    // Decimals add up exactly.
    const sums = months(['2026-01-01', '0.1', null], ['2026-02-01', '0.3', null]);
    expect(line({ ...previous, compare: { with: 'previous', show: 'difference' } }, sums)).toBe('▲ +0.2 from 0.1 the previous month');
  });

  test('is described for screen readers as a person would read it', () => {
    const chart = resolved(
      {
        ...previous,
        title: { text: 'Monthly revenue' },
        value: { column: 'revenue', label: 'Revenue', format: { type: 'currency', currency: 'USD', decimals: 0 } },
        compare: { with: 'previous', label: 'last month' },
      },
      year,
    );
    expect(describeNumber(chart)).toBe('Monthly revenue. Revenue: $1,240, up 12.7% from $1,100 last month.');
    expect(describeNumber(resolved(plain, year))).toBe('1,240.');
  });
});

describe('the history', () => {
  const history: NumberChartConfig = { ...over, history: {} };
  const points = (config: NumberChartConfig, data: ChartData = year) =>
    resolved(config, data).history!.points.map(({ place, y }) => `${place} ${y}`);

  test('is every row up to the latest, in order', () => {
    expect(points(history)).toEqual(['Jan 2026 860', 'Feb 2026 1100', 'Mar 2026 1240']);
    expect(resolved(history, year).history!.time).toBe(true);
    expect(resolved(over, year).history).toBeNull();
  });

  test('can be only the latest values', () => {
    expect(points({ ...history, history: { last: 2 } })).toEqual(['Feb 2026 1100', 'Mar 2026 1240']);
    expect(points({ ...history, history: { last: 50 } })).toHaveLength(3);
  });

  test('has a gap for NULL', () => {
    const gap = months(['2026-01-01', '1', null], ['2026-02-01', null, null], ['2026-03-01', '3', null]);
    expect(points(history, gap)).toEqual(['Jan 2026 1', 'Feb 2026 null', 'Mar 2026 3']);
    const series = (compileSparkline(resolved(history, gap), chartThemes.light) as { series: { data: unknown[] }[] }).series;
    expect(series[0]!.data).toEqual([
      [Date.UTC(2026, 0, 1), 1],
      [Date.UTC(2026, 1, 1), null],
      [Date.UTC(2026, 2, 1), 3],
    ]);
    // A dot at the latest.
    expect(series[1]!.data).toEqual([[Date.UTC(2026, 2, 1), 3]]);
  });

  test('is evenly spaced unless it’s over time', () => {
    const text: ChartData = {
      columns: [
        { name: 'month', type: 'text' },
        { name: 'revenue', type: 'int8' },
      ],
      rows: [
        ['March', '5'],
        ['April', '7'],
      ],
    };
    const chart = resolved(history, text);
    expect([chart.history!.time, chart.history!.points.map(({ x }) => x)]).toEqual([false, [0, 1]]);
  });

  test('needs an over column', () => {
    const result = validateConfig({ ...plain, history: {} });
    expect(result.ok ? [] : result.problems.map(({ message }) => message)).toEqual([
      'A history needs "over", to put the values in order.',
    ]);
  });

  test('shows each value when pointing at it, as text', () => {
    const money: NumberChartConfig = {
      ...history,
      value: { column: 'revenue', format: { type: 'currency', currency: 'USD', decimals: 0, compact: true } },
    };
    const content = historyTooltipContent(resolved(money, year), chartThemes.light, [{ seriesIndex: 0, dataIndex: 1 }]);
    expect((content as HTMLElement).textContent).toBe('Feb 2026·$1,100');
    expect(historyTooltipContent(resolved(money, year), chartThemes.light, [{ seriesIndex: 0, dataIndex: 9 }])).toBe('');
  });

  test('is described in words', () => {
    const dip = months(
      ['2026-01-01', '860', null],
      ['2026-02-01', '790', null],
      ['2026-03-01', '1100', null],
      ['2026-04-01', '1240', null],
    );
    const money: NumberChartConfig = {
      ...history,
      value: { column: 'revenue', label: 'Revenue', format: { type: 'currency', currency: 'USD', decimals: 0 } },
      compare: { with: 'previous', label: 'last month' },
    };
    expect(describeNumber(resolved(money, dip))).toBe(
      'Revenue: $1,240, up 12.7% from $1,100 last month. From Jan 2026 to Apr 2026, it went from $860 to $1,240, lowest $790 in Feb 2026.',
    );
    const peak = months(['2026-01-01', '1', null], ['2026-02-01', '9', null], ['2026-03-01', '5', null]);
    expect(describeHistory(resolved(history, peak))).toBe('From Jan 2026 to Mar 2026, it went from 1 to 5, highest 9 in Feb 2026.');
    expect(describeHistory(resolved(history, months(['2026-01-01', '1', null])))).toBeNull();
  });

  test('gets shorter in a small box, and is left out below the least', () => {
    // A wide box: the number is as large as it gets, and the line has the rest.
    expect(fitWithLine(3.1, 1000, 400, false, true)).toEqual({ size: 84, lineHeight: 96 });
    // A short box: the number gives up a little for the line.
    expect(fitWithLine(3.1, 1000, 110, false, true)).toEqual({ size: 70, lineHeight: 25 });
    // Shorter still, the number keeps its size, and the line is left out.
    expect(fitWithLine(3.1, 1000, 60, false, true)).toEqual({ size: 54, lineHeight: 0 });
    expect(fitWithLine(3.1, 1000, 400, false, false)).toEqual({ size: 84, lineHeight: 0 });
  });
});

describe('the config of a number chart', () => {
  const checked = (config: object) => {
    const result = validateConfig(config);
    return result.ok ? [] : result.problems.map(({ path, message }) => `${formatPath(path)}: ${message}`);
  };

  test('needs an over column to compare with the previous value', () => {
    expect(checked({ ...plain, compare: { with: 'previous' } })).toEqual([
      'compare.with: Comparing with the previous value needs "over", to say which row comes before.',
    ]);
  });

  test('needs another column to compare with', () => {
    expect(checked({ ...plain, compare: { with: 'column' } })).toEqual(['compare.column: Say which column to compare with.']);
    expect(checked({ ...plain, compare: { with: 'column', column: 'revenue' } })).toEqual([
      'compare.column: This is the column with the number. Choose another one to compare with.',
    ]);
    expect(checked({ ...over, compare: { with: 'previous', column: 'target' } })).toEqual([
      'compare.column: Only a comparison with another column has a column.',
    ]);
  });
});

describe('drawing a number', () => {
  const draw = (config: NumberChartConfig, data: ChartData = year) =>
    render(
      <MantineProvider env="test">
        <NumberChart chart={resolved(config, data)} />
      </MantineProvider>,
    );

  test('writes its label, number, and comparison as text', () => {
    draw({ ...previous, value: { column: 'revenue', label: 'Revenue' }, compare: { with: 'previous', label: 'last month' } });
    const figure = screen.getByRole('figure', { name: 'Revenue: 1,240, up 12.7% from 1,100 last month.' });
    expect(figure.textContent).toBe('Revenue1,240▲12.7% from 1,100 last month');
  });

  test('writes text from the data as text', () => {
    const html = '<b>bold</b>';
    draw({ ...plain, value: { column: 'revenue', label: html } });
    expect(screen.getByText(html)).toBeTruthy();
    expect(document.querySelector('b')).toBeNull();
  });

  test('fits its number to its box, without cutting it short', () => {
    // "1,240" is about 3.1 times as wide as it is high.
    expect(fitNumber(3.1, 1000, 400)).toBe(84);
    expect(fitNumber(3.1, 100, 400)).toBe(22);
    expect(fitNumber(3.1, 1000, 34)).toBe(30);
    // In a box too small for it, it's as small as it gets.
    expect(fitNumber(10.5, 60, 400)).toBe(12);
    expect(fitNumber(2.5, 1000, 400, true)).toBe(28);
  });
});
