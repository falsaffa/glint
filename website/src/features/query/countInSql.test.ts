import { describe, expect, test } from 'vitest';

import type { Connection } from '../connections/connectionsSlice';
import { countInSql, targetInside, targetOutside } from './countInSql';

const counted = (sql: string, column = 'total') => countInSql(sql, column, 'postgres')?.sql ?? null;
const google = (sql: string, column = 'total') => countInSql(sql, column, 'bigquery')?.sql ?? null;
/** How a column's name is written in the new query. */
const grouped = (name: string, kind: Connection['kind']) =>
  /GROUP BY (.*)/.exec(countInSql('SELECT 1', name, kind)!.sql)![1];

describe('counting in the SQL', () => {
  test('wraps the query as it was written', () => {
    expect(countInSql('SELECT total FROM orders', 'total', 'postgres')).toEqual({
      sql: `SELECT total, count(*) AS count
FROM (
  SELECT total FROM orders
) AS q
GROUP BY total
ORDER BY total`,
      counts: 'count',
    });
  });

  test('keeps its lines and comments, and drops the semicolon', () => {
    expect(counted('SELECT total -- in dollars\n\nFROM orders; -- all of them\n')).toBe(`SELECT total, count(*) AS count
FROM (
  SELECT total -- in dollars

  FROM orders -- all of them
) AS q
GROUP BY total
ORDER BY total`);
  });

  test('does not indent text that runs over several lines', () => {
    for (const text of ["'a\n  b'", '"a\nb"', '$$a\nb$$', "E'a\\'\nb'"]) {
      const sql = `SELECT total, ${text}\nFROM orders`;
      expect(counted(sql)).toContain(`(\n${sql}\n)`);
    }
  });

  test.each([
    ["SELECT total FROM orders WHERE note = 'a; b'"],
    ["SELECT total FROM orders WHERE note = 'it''s; b'"],
    ["SELECT total FROM orders WHERE note = E'it\\'s; b'"],
    ['SELECT total AS "a;b", total FROM orders'],
    ['SELECT total FROM orders WHERE note = $$it\'s; b$$'],
    ['SELECT total FROM orders WHERE note = $x$ $$; $x$'],
    ['SELECT total /* ; /* ; */ \' */ FROM orders'],
    ['-- first; second\nSELECT total FROM orders'],
    ['WITH big AS (SELECT total FROM orders) SELECT total FROM big'],
    ['VALUES (1), (2)'],
    ['TABLE orders'],
    ['(SELECT total FROM orders) UNION ALL (SELECT total FROM refunds)'],
  ])('leaves everything inside alone: %s', (sql) => {
    const indented = sql.replace(/^/gm, '  ');
    expect(counted(sql)).toContain(`(\n${indented}\n)`);
    expect(counted(`${sql};`)).toBe(counted(sql));
  });

  test.each([
    ['EXPLAIN SELECT total FROM orders'],
    ['SHOW server_version'],
    ['SELECT 1; SELECT 2'],
    ["SELECT 'never closed"],
    ['SELECT "never closed'],
    ['SELECT $$never closed'],
    ['SELECT 1 /* never closed'],
    ['  -- only a comment'],
    [''],
  ])('refuses %s', (sql) => {
    expect(counted(sql)).toBeNull();
  });

  test('quotes names only when Postgres needs it', () => {
    expect(['total', 'order_2', 'Total', 'order', 'user', 'a b', '2nd', 'a"b', '?column?'].map((name) => grouped(name, 'postgres'))).toEqual([
      'total',
      'order_2',
      '"Total"',
      '"order"',
      '"user"',
      '"a b"',
      '"2nd"',
      '"a""b"',
      '"?column?"',
    ]);
    expect(counted('SELECT "Total" FROM orders', 'Total')).toContain('GROUP BY "Total"');
  });

  test('gives the counts a name of their own when the values are called count', () => {
    expect(countInSql('SELECT count FROM visits', 'count', 'postgres')).toMatchObject({ counts: 'how_many' });
  });

  test('knows where filters end up, and where they came from', () => {
    for (const [outside, inside] of [
      ['main/where/status', 'main/from:q/where/status'],
      ['main/cte:recent/where/day', 'main/from:q/cte:recent/where/day'],
      ['main/part:1/where/day', 'main/from:q/part:1/where/day'],
    ] as const) {
      expect(targetInside(outside)).toBe(inside);
      expect(targetOutside(inside)).toBe(outside);
      expect(targetOutside(outside)).toBe(outside);
    }
  });
});

describe('counting in BigQuery’s SQL', () => {
  test('quotes names in backticks, and only when needed', () => {
    const names = ['total', 'Total', '_2', 'order', 'Rows', 'user', 'a b', '2nd', 'größe', 'a`b'];
    expect(names.map((name) => grouped(name, 'bigquery'))).toEqual([
      ...['total', 'Total', '_2', '`order`', '`Rows`', 'user', '`a b`', '`2nd`', '`größe`', '`a\\`b`'],
    ]);
    // Its names are the same in any case.
    expect(countInSql('SELECT Count FROM visits', 'Count', 'bigquery')).toMatchObject({ counts: 'how_many' });
  });

  test.each([
    ['SELECT total FROM `shop.orders` WHERE note = "it\'s; b"'],
    ["SELECT total FROM shop.orders WHERE note = 'it\\'s; b'"],
    ["SELECT total FROM shop.orders WHERE note = r'\\'; b'"],
    ['SELECT total FROM shop.orders WHERE note = """say "hi"; \\""" b"""'],
    ["SELECT total FROM shop.orders WHERE note = ''''; '''"],
    ['SELECT total FROM shop.orders WHERE note = """"""'],
    ["# first; second's\nSELECT total FROM shop.orders"],
    ['#\nSELECT total FROM shop.orders'],
    ["SELECT total /* ; /* ' */ FROM shop.orders"],
    ['WITH big AS (SELECT total FROM shop.orders) SELECT total FROM big'],
    ['FROM shop.orders |> SELECT total'],
  ])('leaves everything inside alone: %s', (sql) => {
    expect(google(sql)).toContain(`(\n${sql.replace(/^/gm, '  ')}\n)`);
    expect(google(`${sql};`)).toBe(google(sql));
  });

  test('does not indent text that runs over several lines', () => {
    const sql = 'SELECT total, """a\nb"""\nFROM shop.orders';
    expect(google(sql)).toContain(`(\n${sql}\n)`);
  });

  test.each([
    ['DECLARE x INT64; SELECT x'],
    ['SELECT 1; SELECT 2'],
    ['SELECT "never closed'],
    ['SELECT """never closed"'],
    ["SELECT '''never closed"],
    ['SELECT `never closed'],
    ['# only a comment'],
    ['CALL shop.refresh()'],
  ])('refuses %s', (sql) => {
    expect(google(sql)).toBeNull();
  });

  test('refuses a column without a name, which the query around it can’t use', () => {
    expect(google('SELECT total * 2 FROM shop.orders', 'f0_')).toBeNull();
  });
});

describe('counting in ClickHouse’s SQL', () => {
  const clickHouse = (sql: string, column = 'total') => countInSql(sql, column, 'clickhouse')?.sql ?? null;

  test('quotes names in backticks, and only when needed', () => {
    const names = ['total', 'eventDate', '_2', 'order', 'date', 'all', 'Rollup', 'null', 'a b', '2nd', 'count()', 'a`b', 'items.price'];
    expect(names.map((name) => grouped(name, 'clickhouse'))).toEqual([
      ...['total', 'eventDate', '_2', 'order', 'date', '`all`', '`Rollup`', '`null`', '`a b`', '`2nd`', '`count()`', '`a\\`b`'],
      '`items.price`',
    ]);
  });

  test.each([
    ["SELECT total FROM orders WHERE note = 'it\\'s; b'"],
    ['SELECT total FROM orders // first; second\'s'],
    ['SELECT total FROM orders # first; second\'s'],
    ['SELECT total FROM orders WHERE note = $a$it\'s; b$a$'],
    ['SELECT total FROM orders WHERE note = ‘it\'s; b’'],
    ['FROM orders SELECT total'],
    ['SELECT total, settings FROM orders WHERE settings = 1'],
    ['SELECT total FROM (SELECT total FROM orders SETTINGS final = 1)'],
    ['SELECT total FROM orders GROUP BY total WITH TOTALS'],
  ])('leaves everything inside alone: %s', (sql) => {
    expect(clickHouse(sql)).toBe(`SELECT total, count(*) AS count\nFROM (\n  ${sql}\n) AS q\nGROUP BY total\nORDER BY total`);
  });

  test('keeps SETTINGS at the end, where they apply to all of it', () => {
    const end = '\n) AS q\nGROUP BY total\nORDER BY total\nSETTINGS final = 1, `max_threads` = 2';
    for (const semicolon of ['', ';', ' ; -- done']) {
      const counts = clickHouse(`SELECT total FROM orders\nSETTINGS final = 1, \`max_threads\` = 2${semicolon}`)!;
      expect(counts.endsWith(end)).toBe(true);
      expect(counts.split('SETTINGS')).toHaveLength(2);
    }
  });

  test.each([['SHOW TABLES'], ['DESCRIBE orders'], ['SELECT 1; SELECT 2'], ["SELECT 'never closed"], ['SELECT $a$never closed']])(
    'refuses %s',
    (sql) => {
      expect(clickHouse(sql)).toBeNull();
    },
  );
});
