import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { ConnectionKind, SyncState } from '../../gen/glint/v1/connection_pb';
import { ReadStepsResponseSchema } from '../../gen/glint/v1/query_pb';
import { renderRoutes } from '../../test-utils';
import { QueryPage } from './QueryPage';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  getSchema: vi.fn(),
  syncSchema: vi.fn(),
  runQuery: vi.fn(),
  readSteps: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ connectionClient: api, schemaClient: api, queryClient: api }));
// CodeMirror needs real layout, which jsdom doesn't have.
vi.mock('./SqlEditor', () => ({
  SqlEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="Query" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));

const mongo = {
  id: 'm1',
  name: 'Web orders',
  kind: ConnectionKind.MONGODB,
  mongodb: { address: 'db:27017', database: 'shop', username: 'reader', authDatabase: 'shop', replicaSet: '' },
  timeZone: 'UTC',
  syncState: SyncState.SUCCEEDED,
  syncError: '',
  syncedAt: timestampFromMs(0),
};

const query = '{"collection": "orders", "pipeline": [{"$match": {"status": "paid"}}, {"$limit": 5}]}';
const fields = { known: true, fields: [{ name: 'status', type: 'string' }, { name: 'total', type: 'number' }] };

beforeEach(() => {
  localStorage.clear();
  api.listConnections.mockReset().mockResolvedValue({ connections: [mongo] });
  api.getSchema.mockReset().mockResolvedValue({ tables: [] });
  api.runQuery.mockReset().mockResolvedValue({ outcome: { case: 'result', value: { columns: [], rows: [], truncated: false } } });
  api.readSteps.mockReset().mockResolvedValue(
    create(ReadStepsResponseSchema, {
      fieldsBefore: fields,
      steps: [
        {
          stage: '$match',
          kind: 'Match',
          summary: 'status',
          range: { start: 38, end: 65 },
          form: { case: 'match', value: { conditions: [{ field: 'status', op: 'is', values: [{ text: 'paid', type: 'string' }] }] } },
          fieldsAfter: fields,
        },
        {
          stage: '$limit',
          kind: 'Limit',
          summary: 'to 5',
          range: { start: 67, end: 80 },
          form: { case: 'limit', value: { limit: 5n } },
          fieldsAfter: fields,
        },
      ],
    }),
  );
});

function renderPage() {
  return renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/m1');
}

const editor = () => screen.getByLabelText<HTMLTextAreaElement>('Query');

async function chooseFromMenu(button: HTMLElement, item: string) {
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

test('a query is one step until Multi-step aggregates is switched on, which stays for the next chart', async () => {
  renderPage();
  fireEvent.change(await screen.findByLabelText('Query'), { target: { value: query } });
  const multiStep = await screen.findByRole('switch', { name: /^Multi-step aggregates/ });
  expect(screen.queryByRole('button', { name: /^Step 1/ })).toBeNull();
  expect(api.readSteps).not.toHaveBeenCalled();

  fireEvent.click(multiStep);
  expect(await screen.findByRole('button', { name: 'Step 1: Match: status' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Step 2: Limit to 5' })).toBeTruthy();
  expect(api.readSteps).toHaveBeenCalledWith({ connectionId: 'm1', query }, expect.anything());

  cleanup();
  renderPage();
  expect((await screen.findByRole<HTMLInputElement>('switch', { name: /^Multi-step aggregates/ })).checked).toBe(true);
});

test('steps are added, moved, and removed in the query, and the results can stop after one', async () => {
  localStorage.setItem('glint.multiStepAggregates', 'true');
  renderPage();
  fireEvent.change(await screen.findByLabelText('Query'), { target: { value: query } });
  await screen.findByRole('button', { name: 'Step 1: Match: status' });

  // A Sort from its form, at the end. The form offers the fields that come out of the step before.
  await chooseFromMenu(screen.getByRole('button', { name: '+ Step' }), 'Sort');
  const sort = await screen.findByRole('form', { name: 'Sort step' });
  fireEvent.change(within(sort).getByRole('combobox', { name: 'Sort by field 1' }), { target: { value: 'total' } });
  fireEvent.click(within(sort).getByRole('button', { name: 'Add step' }));
  expect(editor().value).toBe(
    '{"collection": "orders", "pipeline": [{"$match": {"status": "paid"}}, {"$limit": 5}, {"$sort": {"total": 1}}]}',
  );

  // A form that can't be written says why, and writes nothing.
  fireEvent.click(screen.getByRole('button', { name: 'Step 2: Limit to 5' }));
  const limit = await screen.findByRole('form', { name: 'Limit step' });
  fireEvent.change(within(limit).getByRole('textbox', { name: 'Limit to' }), { target: { value: 'ten' } });
  fireEvent.click(within(limit).getByRole('button', { name: 'Change step' }));
  expect((await within(limit).findByRole('alert')).textContent).toContain('The limit is a whole number');
  fireEvent.change(within(limit).getByRole('textbox', { name: 'Limit to' }), { target: { value: '20' } });
  fireEvent.click(within(limit).getByRole('button', { name: 'Change step' }));
  expect(editor().value).toContain('{"$limit": 20}');

  await chooseFromMenu(screen.getByRole('button', { name: 'Actions for step 2' }), 'Move earlier');
  expect(editor().value).toBe(
    '{"collection": "orders", "pipeline": [{"$limit": 20}, {"$match": {"status": "paid"}}, {"$sort": {"total": 1}}]}',
  );
  await chooseFromMenu(screen.getByRole('button', { name: 'Actions for step 1' }), 'Remove');
  expect(editor().value).toBe('{"collection": "orders", "pipeline": [{"$match": {"status": "paid"}}, {"$sort": {"total": 1}}]}');
  // Nothing has run yet.
  expect(api.runQuery).not.toHaveBeenCalled();

  // The results after a step run at once, and say so, until Show all steps.
  await chooseFromMenu(screen.getByRole('button', { name: 'Actions for step 1' }), 'See the results after this step');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));
  expect(api.runQuery.mock.calls[0]![0]).toEqual({ connectionId: 'm1', query: editor().value, stopAfterStep: 1 });
  expect(screen.getByText('After step 1 of 2')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show all steps' }));
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(2));
  expect(api.runQuery.mock.calls[1]![0]).toEqual({ connectionId: 'm1', query: editor().value });
  expect(screen.queryByText(/^After step/)).toBeNull();
});

test('a step without a form is added as its shape, and a query that can’t be read has no steps', async () => {
  localStorage.setItem('glint.multiStepAggregates', 'true');
  renderPage();
  fireEvent.change(await screen.findByLabelText('Query'), { target: { value: query } });
  await screen.findByRole('button', { name: 'Step 1: Match: status' });
  await chooseFromMenu(screen.getByRole('button', { name: '+ Step' }), 'Unwind');
  expect(editor().value).toBe(
    '{"collection": "orders", "pipeline": [{"$match": {"status": "paid"}}, {"$limit": 5}, {"$unwind": "$field"}]}',
  );

  api.readSteps.mockResolvedValue(create(ReadStepsResponseSchema, { unreadable: 'The pipeline is a list of stages, in [ and ].' }));
  fireEvent.change(editor(), { target: { value: '{"collection": "orders", "pipeline": {}}' } });
  expect(await screen.findByText('Glint can’t read the steps in this query')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Step 1/ })).toBeNull();
});
