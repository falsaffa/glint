import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { SyncState } from '../../gen/glint/v1/connection_pb';
import { FilterKind, GrainUnit } from '../../gen/glint/v1/filter_pb';
import { renderRoutes } from '../../test-utils';
import { QueryPage } from '../query/QueryPage';
import { toProto } from './time';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  getSchema: vi.fn(),
  runQuery: vi.fn(),
  findFilters: vi.fn(),
  listFilterValues: vi.fn(),
}));
vi.mock('../../api/clients', () => ({
  connectionClient: api,
  schemaClient: api,
  queryClient: api,
  filterClient: api,
}));
// ECharts needs a canvas. This shows what would be drawn instead.
vi.mock('../../charts/EChart', () => ({ default: ({ label }: { label: string }) => <div role="img" aria-label={label} /> }));
vi.mock('../query/SqlEditor', () => ({
  SqlEditor: ({ value, onChange, highlighted }: { value: string; onChange: (value: string) => void; highlighted: unknown }) => (
    <textarea
      aria-label="SQL"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      data-highlighted={JSON.stringify(highlighted)}
    />
  ),
}));

const sql =
  "SELECT date_trunc('month', created_at) AS month, count(*) AS n FROM orders WHERE created_at >= '2026-01-01' GROUP BY date_trunc('month', created_at)";

const period = {
  target: 'main/where/created_at',
  place: 'main query',
  column: 'created_at',
  columnName: 'created_at',
  kind: FilterKind.DATE,
  written: toProto({ kind: 'absolute', from: { value: '2026-01-01', inclusive: true }, to: null }),
  writtenQuery: "created_at >= '2026-01-01'",
  ranges: [{ start: 81, end: 107 }],
};

const fromDay = [GrainUnit.DAY, GrainUnit.WEEK, GrainUnit.MONTH, GrainUnit.QUARTER, GrainUnit.YEAR];
const fromSecond = [GrainUnit.SECOND, GrainUnit.MINUTE, GrainUnit.HOUR, ...fromDay];

function grain(key: string, place: string, unit: GrainUnit | null = GrainUnit.MONTH, grainUnits = fromSecond) {
  return {
    target: key,
    place,
    column: 'created_at',
    columnName: 'created_at',
    kind: FilterKind.TIME_GRAIN,
    writtenGrain: unit === null ? undefined : { unit },
    grainUnits,
    writtenQuery: "date_trunc('month', created_at)",
    ranges: [
      { start: 18, end: 25 },
      { start: 128, end: 135 },
    ],
  };
}

const byMonth = grain('main/grain/created_at', 'main query');

beforeEach(() => {
  api.listConnections.mockReset().mockResolvedValue({
    connections: [
      {
        id: 'c1',
        name: 'Shop',
        host: 'db',
        port: 5432,
        database: 'shop',
        username: 'reader',
        sslMode: 2,
        timeZone: 'UTC',
        syncState: SyncState.SUCCEEDED,
        syncError: '',
        syncedAt: timestampFromMs(0),
      },
    ],
  });
  api.getSchema.mockReset().mockResolvedValue({ tables: [] });
  api.runQuery.mockReset().mockResolvedValue({
    outcome: {
      case: 'result',
      value: { columns: [{ name: 'n', type: 'int8' }], rows: [], truncated: false, durationMs: 1n },
    },
  });
  api.findFilters.mockReset().mockResolvedValue({ targets: [period, byMonth], unreadable: '' });
  api.listFilterValues.mockReset().mockResolvedValue({ values: [], more: false, fromColumn: false });
});

function lastRun() {
  return api.runQuery.mock.lastCall![0] as {
    query: string;
    filters?: { targets: string[]; name: string; value: { case: string; value: unknown } }[];
  };
}

async function open() {
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: sql } });
  fireEvent.click(await screen.findByRole('tab', { name: 'Filters' }));
}

const grainSwitch = 'Change the time grain of created_at in the main query';

test('a time grain is switched on like a filter, and changes the unit for one run', async () => {
  await open();
  const card = within(await screen.findByRole('switch', { name: grainSwitch }).then((s) => s.closest('[role="group"]') as HTMLElement));
  expect(card.getByText('Time grain')).toBeTruthy();
  expect(card.getByText('By month')).toBeTruthy();
  // Nothing is above the chart until it's switched on.
  expect(screen.queryByRole('button', { name: /^Group by:/ })).toBeNull();

  fireEvent.click(screen.getByRole('switch', { name: grainSwitch }));
  expect(await screen.findByRole('button', { name: 'Group by: Month' })).toBeTruthy();
  expect((card.getByLabelText('Name') as HTMLInputElement).value).toBe('Group by');
  // Its value is the SQL's own, so nothing runs.
  expect(api.runQuery).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Group by: Month' }));
  const units = within(await screen.findByRole('group', { name: 'Group time by' }));
  expect(units.getAllByRole('button').map((b) => b.textContent)).toEqual(['Second', 'Minute', 'Hour', 'Day', 'Week', 'Month', 'Quarter', 'Year']);
  expect(units.getByRole('button', { name: 'Month' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(units.getByRole('button', { name: 'Week' }));

  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));
  expect(lastRun().query).toBe(sql);
  expect(lastRun().filters).toEqual([
    expect.objectContaining({
      targets: ['main/grain/created_at'],
      name: 'Group by',
      value: { case: 'grain', value: expect.objectContaining({ unit: GrainUnit.WEEK }) },
    }),
  ]);
  expect(await screen.findByRole('button', { name: 'Group by: Week' })).toBeTruthy();
  // The SQL is as written.
  expect((screen.getByLabelText('SQL') as HTMLTextAreaElement).value).toBe(sql);

  fireEvent.click(screen.getByRole('button', { name: 'Use the chart’s own time grain for Group by' }));
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(2));
  expect(lastRun().filters).toBeUndefined();
  expect(await screen.findByRole('button', { name: 'Group by: Month' })).toBeTruthy();
});

test('pointing at a time grain highlights its units in the SQL', async () => {
  await open();
  const card = (await screen.findByRole('switch', { name: grainSwitch })).closest('[role="group"]') as HTMLElement;
  fireEvent.mouseEnter(card);
  expect(screen.getByLabelText('SQL').getAttribute('data-highlighted')).toBe(
    JSON.stringify([
      { from: 18, to: 25 },
      { from: 128, to: 135 },
    ]),
  );
});

test('a time grain can also change other time grains, but never a condition', async () => {
  api.findFilters.mockResolvedValue({
    targets: [period, byMonth, grain('main/cte:refunds/grain/created_at', 'CTE refunds')],
    unreadable: '',
  });
  await open();
  fireEvent.click(await screen.findByRole('switch', { name: grainSwitch }));
  fireEvent.click(await screen.findByRole('combobox', { name: 'Also changes' }));
  const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
  expect(options).toEqual(['created_at · CTE refunds']);
  fireEvent.click(screen.getByRole('option', { name: 'created_at · CTE refunds' }));

  fireEvent.click(screen.getByRole('button', { name: 'Group by: Month' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Year' }));
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));
  expect(lastRun().filters).toEqual([
    expect.objectContaining({ targets: ['main/grain/created_at', 'main/cte:refunds/grain/created_at'] }),
  ]);
});

test('only the units that everything it changes can be given are offered', async () => {
  // A date has no hours.
  const refunds = grain('main/cte:refunds/grain/refunded_on', 'CTE refunds', GrainUnit.MONTH, fromDay);
  api.findFilters.mockResolvedValue({ targets: [byMonth, refunds], unreadable: '' });
  await open();
  fireEvent.click(await screen.findByRole('switch', { name: grainSwitch }));
  const offered = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Group by: Month' }));
    const units = within(await screen.findByRole('group', { name: 'Group time by' }));
    const names = units.getAllByRole('button').map((b) => b.textContent);
    fireEvent.click(screen.getByRole('button', { name: 'Group by: Month' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Group time by' })).toBeNull());
    return names;
  };
  expect(await offered()).toContain('Hour');

  fireEvent.click(await screen.findByRole('combobox', { name: 'Also changes' }));
  fireEvent.click(await screen.findByRole('option', { name: 'created_at · CTE refunds' }));
  expect(await offered()).toEqual(['Day', 'Week', 'Month', 'Quarter', 'Year']);
});

test('a unit Glint has no word for shows as its SQL, and can still be changed', async () => {
  api.findFilters.mockResolvedValue({ targets: [{ ...grain('main/grain/created_at', 'main query', null), writtenQuery: "date_trunc('decade', created_at)" }], unreadable: '' });
  await open();
  fireEvent.click(await screen.findByRole('switch', { name: grainSwitch }));
  fireEvent.click(await screen.findByRole('button', { name: "Group by: date_trunc('decade', created_at)" }));
  fireEvent.click(await screen.findByRole('button', { name: 'Day' }));
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));
  expect(await screen.findByRole('button', { name: 'Group by: Day' })).toBeTruthy();
});

test('a column that’s filtered and grouped has a card for each, with a name of its own', async () => {
  await open();
  await screen.findByRole('switch', { name: grainSwitch });
  const names = within(screen.getByRole('tabpanel', { name: 'Filters' }))
    .getAllByRole('group')
    .map((card) => card.getAttribute('aria-label'));
  expect(names).toEqual(['created_at in the main query', 'Time grain of created_at in the main query']);
});
