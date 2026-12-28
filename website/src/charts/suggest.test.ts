import { describe, expect, test } from 'vitest';

import { sampleData } from './samples/data';
import { resolveChart, type ChartData } from './resolve';
import { suggestConfig, suggestOrTable } from './suggest';

/** Describes columns as "name type", and rows as space-separated values. */
function table(columns: string[], ...rows: string[]): ChartData {
  return {
    columns: columns.map((column) => {
      const [name = '', type = ''] = column.split(' ');
      return { name, type };
    }),
    rows: rows.map((row) => row.split(' ').map((value) => (value === 'null' ? null : value))),
  };
}

function suggest(data: ChartData) {
  const config = suggestConfig(data);
  if (!config) {
    return null;
  }
  const { type, column, splitBy } = config.series[0]!;
  return [type, config.x.column, column, splitBy?.column, resolveChart(config, data).ok];
}

describe('suggesting a chart', () => {
  test('draws dates as a line and text as bars', () => {
    expect(suggest(sampleData)).toEqual(['line', 'week', 'week_of_quarter', undefined, true]);
    expect(suggest(table(['total numeric', 'city text'], '1 Oslo', '2 Rome'))).toEqual(['bar', 'city', 'total', undefined, true]);
  });

  test('knows BigQuery’s names for dates and numbers', () => {
    const data = table(['n int64', 'at datetime', 'total bignumeric'], '7 2026-01-31T07:30:00 1.5', '7 2026-02-28T00:00:00 2');
    expect(suggest(data)).toEqual(['line', 'at', 'n', undefined, true]);
    expect(suggest(table(['city string', 'share float64'], 'Oslo 0.5'))).toEqual(['bar', 'city', 'share', undefined, true]);
  });

  test('uses a number for X if there is nothing else', () => {
    expect(suggest(table(['year int4', 'total int8'], '2025 1', '2026 2'))).toEqual(['bar', 'year', 'total', undefined, true]);
  });

  test('avoids IDs as Y values', () => {
    const data = table(['name text', 'customer_id int4', 'paid int4'], 'Ada 7 10');
    expect(suggest(data)?.[2]).toBe('paid');
    expect(suggest(table(['name text', 'id int4'], 'Ada 7'))?.[2]).toBe('id');
  });

  test('splits rows that share an X value', () => {
    const data = table(
      ['month date', 'note text', 'region text', 'revenue numeric'],
      '2026-01-01 a EU 1',
      '2026-01-01 a US 2',
      '2026-02-01 b EU 3',
      '2026-02-01 b US null',
    );
    expect(suggest(data)).toEqual(['line', 'month', 'revenue', 'region', true]);
  });

  test('leaves repeats alone if no split would help', () => {
    expect(suggest(table(['city text', 'kind text', 'total int4'], 'Oslo a 1', 'Oslo a 2'))).toEqual(['bar', 'city', 'total', undefined, false]);
  });

  test('shows how a lone column of numbers spreads out', () => {
    const first = (columns: string[], ...rows: string[]) => suggestOrTable(table(columns, ...rows));
    expect(first(['total numeric'], '1.5', '2', 'null')).toEqual({
      version: 1,
      type: 'distribution',
      values: { column: 'total' },
    });
    // An ID measures nothing, and NaN has no place on a chart.
    expect(first(['customer_id int4'], '1', '2').type).toBe('table');
    expect(first(['total numeric'], '1', 'NaN').type).toBe('table');
    expect(first(['total numeric'], 'null', 'null').type).toBe('table');
    expect(first(['size text'], '1', '2').type).toBe('table');
    expect(first(['items int4', 'orders int8'], '1 5', '2 9').type).toBe('series');
  });

  test('shows one number as a number', () => {
    const first = (columns: string[], ...rows: string[]) => suggestOrTable(table(columns, ...rows));
    expect(first(['total numeric'], '1.5')).toEqual({ version: 1, type: 'number', value: { column: 'total' } });
    // A sum of no rows is NULL, which shows as "No value".
    expect(first(['total numeric'], 'null').type).toBe('number');
    expect(first(['customer_id int4'], '7').type).toBe('table');
    expect(first(['total numeric'], 'NaN').type).toBe('table');
    expect(first(['name text'], 'Ada').type).toBe('table');
    expect(first(['total numeric', 'city text'], '1 Oslo').type).toBe('series');
  });

  test('skips columns it can’t use', () => {
    const data = table(['a text', 'a text', 'b text', 'c float8', 'd float8'], 'x y z NaN 1');
    expect(suggest(data)).toEqual(['bar', 'b', 'd', undefined, true]);
    expect(suggest(table(['count int8'], '5'))).toBeNull();
    expect(suggest(table(['name text'], 'Ada'))).toBeNull();
  });
});

test('knows ClickHouse’s names for dates and numbers', () => {
  const data = table(['n uint64', 'at datetime64', 'total decimal'], '7 2026-01-31T07:30:00.123456789 1.5', '7 2026-02-28T00:00:00 2');
  expect(suggest(data)).toEqual(['line', 'at', 'n', undefined, true]);
  expect(suggest(table(['city string', 'share float32'], 'Oslo 0.5'))).toEqual(['bar', 'city', 'share', undefined, true]);
  expect(suggest(table(['day date32', 'n uint256'], '1900-01-01 5'))).toEqual(['line', 'day', 'n', undefined, true]);
});
