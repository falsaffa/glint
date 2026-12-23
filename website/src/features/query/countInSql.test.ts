import { describe, expect, test } from 'vitest';

import { countInSql, quoteName, targetInside, targetOutside } from './countInSql';

const counted = (sql: string, column = 'total') => countInSql(sql, column)?.sql ?? null;

describe('counting in the SQL', () => {
  test('wraps the query as it was written', () => {
    expect(countInSql('SELECT total FROM orders', 'total')).toEqual({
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
    expect(['total', 'order_2', 'Total', 'order', 'user', 'a b', '2nd', 'a"b', '?column?'].map(quoteName)).toEqual([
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
    expect(countInSql('SELECT count FROM visits', 'count')).toMatchObject({ counts: 'how_many' });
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
