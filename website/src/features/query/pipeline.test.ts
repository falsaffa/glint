import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { json } from '@codemirror/lang-json';
import { EditorState } from '@codemirror/state';
import { expect, test } from 'vitest';

import { formatQuery, languages } from './languages';
import { countInPipeline, formatPipeline, pipelineCompletions } from './pipeline';
import type { SchemaTable } from './schemaSlice';

test('formatting lays a query out, and keeps every value as it was written', () => {
  const query = `{"collection":"orders","pipeline":[{"$match":{"total":{"$gte":1.50},"big":12345678901234567890,"at":{"$date":"2026-01-01T00:00:00Z"}}},{"$group":{"_id":{"region":"$customer.region","month":{"$dateTrunc":{"date":"$at","unit":"month"}}},"total":{"$sum":"$total"}}},{"$sort":{"_id":1}}]}`;
  expect(formatPipeline(query)).toBe(`{
  "collection": "orders",
  "pipeline": [
    {
      "$match": {
        "total": {"$gte": 1.50},
        "big": 12345678901234567890,
        "at": {"$date": "2026-01-01T00:00:00Z"}
      }
    },
    {
      "$group": {
        "_id": {
          "region": "$customer.region",
          "month": {"$dateTrunc": {"date": "$at", "unit": "month"}}
        },
        "total": {"$sum": "$total"}
      }
    },
    {"$sort": {"_id": 1}}
  ]
}`);
  expect(formatQuery(query, languages.mongodb)).toBe(formatPipeline(query));
  // Formatting twice changes nothing more.
  expect(formatPipeline(formatPipeline(query)!)).toBe(formatPipeline(query));
  // Text that isn't JSON is left alone.
  expect(formatPipeline('{"collection": "orders", "pipeline": [')).toBeNull();
  expect(formatPipeline('db.orders.aggregate([])')).toBeNull();
});

test('Count in the query adds stages that count each value, keeping the column’s name', () => {
  const query = `{
  "collection": "orders",
  "pipeline": [
    {"$match": {"status": "paid"}}
  ]
}`;
  expect(countInPipeline(query, 'customer.city')).toEqual({
    sql: `{
  "collection": "orders",
  "pipeline": [
    {"$match": {"status": "paid"}},
    {"$group": {"_id": "$customer.city", "count": {"$sum": 1}}},
    {"$sort": {"_id": 1}},
    {"$project": {"_id": 0, "customer.city": "$_id", "count": 1}}
  ]
}`,
    counts: 'count',
  });
  const empty = countInPipeline('{"collection": "orders", "pipeline": []}', 'count');
  expect(empty?.counts).toBe('how_many');
  expect(JSON.parse(empty!.sql)).toEqual({
    collection: 'orders',
    pipeline: [
      { $group: { _id: '$count', how_many: { $sum: 1 } } },
      { $sort: { _id: 1 } },
      { $project: { _id: 0, count: '$_id', how_many: 1 } },
    ],
  });
  expect(countInPipeline('{"collection": "orders"', 'status')).toBeNull();
  expect(countInPipeline('{"collection": "orders", "pipeline": {}}', 'status')).toBeNull();
  expect(languages.mongodb.countIn(query, 'status')).not.toBeNull();
});

test('suggests collections, fields, and stages where each goes', async () => {
  const column = (name: string) => ({ name, type: 'string', nullable: true, primaryKey: false, comment: '' });
  const tables: SchemaTable[] = [
    { id: '1', schema: 'shop', name: 'orders', kind: 'table', comment: '', columns: [column('created_at'), column('customer.city')], foreignKeys: [] },
    { id: '2', schema: 'shop', name: 'customers', kind: 'table', comment: '', columns: [column('name')], foreignKeys: [] },
  ];
  const source = pipelineCompletions(tables);
  const suggested = async (doc: string) => {
    const state = EditorState.create({ doc, extensions: [json()] });
    const result = (await source(new CompletionContext(state, doc.length, true))) as CompletionResult | null;
    return result?.options.map((option) => option.label) ?? null;
  };
  expect(await suggested('{"collection": "')).toEqual(['orders', 'customers']);
  expect(await suggested('{"collection": "orders", "pipeline": [{"$lookup": {"from": "c')).toEqual(['orders', 'customers']);
  expect(await suggested('{"collection": "orders", "pipeline": [{"$group": {"_id": "$')).toEqual([
    '$created_at',
    '$customer.city',
    '$name',
  ]);
  expect(await suggested('{"collection": "orders", "pipeline": [{"$m')).toContain('$match');
  expect(await suggested('{"collection": "orders", "pipeline": [{"$match": {"status": "pa')).toBeNull();
});
