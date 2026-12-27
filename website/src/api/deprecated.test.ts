import { create } from '@bufbuild/protobuf';
import { expect, test } from 'vitest';

import { DashboardInputSchema, UpdateDashboardRequestSchema } from '../gen/glint/v1/dashboard_pb';
import { RunQueryRequestSchema } from '../gen/glint/v1/query_pb';
import { deprecatedFieldsIn } from './deprecated';

test('finds deprecated fields that a request sets, inside lists too', () => {
  expect(deprecatedFieldsIn(RunQueryRequestSchema, create(RunQueryRequestSchema, { connectionId: 'c1', query: 'SELECT 1' }))).toEqual([]);
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- what this looks for
  const old = create(RunQueryRequestSchema, { connectionId: 'c1', sql: 'SELECT 1' });
  expect(deprecatedFieldsIn(RunQueryRequestSchema, old)).toEqual(['sql']);
  const update = create(UpdateDashboardRequestSchema, {
    id: 'b1',
    input: create(DashboardInputSchema, {
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- what this looks for
      charts: [{ title: 'A', query: 'SELECT 1' }, { title: 'B', sql: 'SELECT 2' }],
    }),
  });
  expect(deprecatedFieldsIn(UpdateDashboardRequestSchema, update)).toEqual(['input.charts[1].sql']);
});
