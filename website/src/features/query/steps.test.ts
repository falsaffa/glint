import { describe, expect, test } from 'vitest';

import { insertStage, removeStage, replaceStage, stageSpans, swapStages } from './pipeline';
import { dayStart, FormError, stepLabel, writeGroup, writeLimit, writeMatch, writeSort } from './steps';

// The server's pipeline tests read these same stages back into their forms, in
// TestFormsReadBackWhatTheWebsiteWrites.
describe('forms write their stage', () => {
  test('a Group by fields and a date’s unit, in the connection’s time zone', () => {
    expect(
      writeGroup(
        {
          keys: [
            { name: '', field: 'customer.id', unit: '', timeZone: '' },
            { name: '', field: 'created_at', unit: 'month', timeZone: '' },
          ],
          values: [
            { name: '', op: 'sum', field: 'total' },
            { name: 'orders', op: 'count', field: '' },
          ],
        },
        'Europe/Paris',
      ),
    ).toBe(
      '{"$group": {"_id": {"id": "$customer.id", "month": {"$dateTrunc": {"date": "$created_at", "unit": "month", "timezone": "Europe/Paris"}}}, "total": {"$sum": "$total"}, "orders": {"$sum": 1}}}',
    );
  });

  test('a Group of one field, of nothing, and by week', () => {
    expect(writeGroup({ keys: [{ name: '', field: '_id.month', unit: '', timeZone: '' }], values: [{ name: '', op: 'avg', field: 'total' }] }, 'UTC')).toBe(
      '{"$group": {"_id": "$_id.month", "total": {"$avg": "$total"}}}',
    );
    expect(writeGroup({ keys: [], values: [{ name: 'most', op: 'max', field: 'total' }] }, 'UTC')).toBe(
      '{"$group": {"_id": null, "most": {"$max": "$total"}}}',
    );
    expect(writeGroup({ keys: [{ name: '', field: 'at', unit: 'week', timeZone: 'Asia/Tokyo' }], values: [] }, 'UTC')).toBe(
      '{"$group": {"_id": {"$dateTrunc": {"date": "$at", "unit": "week", "timezone": "Asia/Tokyo", "startOfWeek": "monday"}}}}',
    );
  });

  test('a Match with each way of comparing', () => {
    expect(
      writeMatch(
        {
          conditions: [
            { field: 'status', op: 'one_of', type: 'string', values: ['paid', 'sent'] },
            { field: 'total', op: 'between', type: 'number', values: ['10', '20.5'] },
            { field: 'created_at', op: 'since', type: 'date', values: ['2026-01-01'] },
            { field: 'gift', op: 'is', type: 'bool', values: ['true'] },
            { field: 'region', op: 'is_not', type: 'string', values: ['North'] },
          ],
        },
        'UTC',
      ),
    ).toBe(
      '{"$match": {"status": {"$in": ["paid", "sent"]}, "total": {"$gte": 10, "$lte": 20.5}, "created_at": {"$gte": {"$date": "2026-01-01T00:00:00Z"}}, "gift": true, "region": {"$ne": "North"}}}',
    );
  });

  test('a Sort and a Limit', () => {
    expect(writeSort({ keys: [{ field: '_id.month', descending: false }, { field: 'total', descending: true }] })).toBe(
      '{"$sort": {"_id.month": 1, "total": -1}}',
    );
    expect(writeLimit({ limit: '10' })).toBe('{"$limit": 10}');
  });
});

test('a value typed with quotes, $, or { stays a value', () => {
  const stage = writeMatch(
    { conditions: [{ field: 'name', op: 'is', type: 'string', values: ['"}, {"$where": "1"} $x {'] }] },
    'UTC',
  );
  expect(stage).toBe('{"$match": {"name": "\\"}, {\\"$where\\": \\"1\\"} $x {"}}');
  expect(JSON.parse(stage)).toEqual({ $match: { name: '"}, {"$where": "1"} $x {' } });
});

test('a form that can’t be written says why', () => {
  const fails = (write: () => string, message: RegExp) => {
    expect(write).toThrow(FormError);
    expect(write).toThrow(message);
  };
  fails(() => writeMatch({ conditions: [{ field: 'total', op: 'is', type: 'number', values: ['ten'] }] }, 'UTC'), /a number/);
  fails(() => writeMatch({ conditions: [{ field: 'at', op: 'since', type: 'date', values: ['January'] }] }, 'UTC'), /a day/);
  fails(() => writeMatch({ conditions: [{ field: '', op: 'is', type: 'string', values: ['x'] }] }, 'UTC'), /Choose a field/);
  fails(
    () =>
      writeMatch(
        {
          conditions: [
            { field: 'a', op: 'is', type: 'string', values: ['x'] },
            { field: 'a', op: 'is_not', type: 'string', values: ['y'] },
          ],
        },
        'UTC',
      ),
    /two conditions/,
  );
  fails(() => writeGroup({ keys: [], values: [{ name: 'a.b', op: 'count', field: '' }] }, 'UTC'), /can’t be a name/);
  fails(
    () =>
      writeGroup(
        {
          keys: [],
          values: [
            { name: '', op: 'sum', field: 'total' },
            { name: '', op: 'avg', field: 'total' },
          ],
        },
        'UTC',
      ),
    /Two things are named “total”/,
  );
  fails(() => writeLimit({ limit: '0' }), /whole number/);
  fails(() => writeSort({ keys: [] }), /Add a field/);
});

test('a day starts at midnight in the connection’s time zone', () => {
  expect(dayStart('2026-01-01', 'UTC')).toBe('2026-01-01T00:00:00Z');
  expect(dayStart('2026-01-01', 'Europe/Paris')).toBe('2025-12-31T23:00:00Z');
  expect(dayStart('2026-07-01', 'Europe/Paris')).toBe('2026-06-30T22:00:00Z');
  expect(dayStart('2026-03-08', 'America/New_York')).toBe('2026-03-08T05:00:00Z');
});

test('a step reads as words', () => {
  expect(stepLabel({ kind: 'Group', summary: 'by month of created_at: sum of total' })).toBe(
    'Group by month of created_at: sum of total',
  );
  expect(stepLabel({ kind: 'Match', summary: 'status, created_at' })).toBe('Match: status, created_at');
  expect(stepLabel({ kind: '$geoNear', summary: '' })).toBe('$geoNear');
});

describe('stages change in place', () => {
  const lines = `{
  "collection": "orders",
  "pipeline": [
    {"$match": {"status": "paid"}},
    {"$limit": 5}
  ]
}`;
  const oneLine = '{"collection": "orders", "pipeline": [{"$match": {}}, {"$limit": 5}]}';

  test('a stage goes in between others, laid out as they are', () => {
    expect(insertStage(lines, 1, '{"$sort": {"a": 1}}')?.query).toBe(`{
  "collection": "orders",
  "pipeline": [
    {"$match": {"status": "paid"}},
    {"$sort": {"a": 1}},
    {"$limit": 5}
  ]
}`);
    const end = insertStage(oneLine, 2, '{"$count": "n"}')!;
    expect(end.query).toBe('{"collection": "orders", "pipeline": [{"$match": {}}, {"$limit": 5}, {"$count": "n"}]}');
    expect(end.query.slice(end.from, end.to)).toBe('{"$count": "n"}');
    expect(insertStage('{"collection": "orders", "pipeline": []}', 0, '{"$limit": 1}')?.query).toBe(
      '{"collection": "orders", "pipeline": [{"$limit": 1}]}',
    );
  });

  test('a stage is removed with what separates it', () => {
    expect(removeStage(lines, 0)).toBe(`{
  "collection": "orders",
  "pipeline": [
    {"$limit": 5}
  ]
}`);
    expect(removeStage(oneLine, 1)).toBe('{"collection": "orders", "pipeline": [{"$match": {}}]}');
    expect(removeStage('{"collection": "orders", "pipeline": [ {"$limit": 1} ]}', 0)).toBe(
      '{"collection": "orders", "pipeline": []}',
    );
  });

  test('stages swap places, and one is replaced', () => {
    const later = swapStages(oneLine, 0, 1)!;
    expect(later.query).toBe('{"collection": "orders", "pipeline": [{"$limit": 5}, {"$match": {}}]}');
    expect(later.query.slice(later.from, later.to)).toBe('{"$match": {}}');
    const earlier = swapStages(oneLine, 1, 0)!;
    expect(earlier.query.slice(earlier.from, earlier.to)).toBe('{"$limit": 5}');
    expect(replaceStage(oneLine, 1, '{"$limit": 10}')?.query).toBe(
      '{"collection": "orders", "pipeline": [{"$match": {}}, {"$limit": 10}]}',
    );
    expect(stageSpans('{"collection": ')).toBeNull();
  });
});
