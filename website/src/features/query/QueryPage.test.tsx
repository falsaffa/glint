import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { MantineProvider } from '@mantine/core';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { ConnectionKind, SyncState } from '../../gen/glint/v1/connection_pb';
import { renderRoutes } from '../../test-utils';
import { QueryPage, SavedChartPage } from './QueryPage';
import { locate } from './querySlice';
import { SchemaBrowser } from './SchemaBrowser';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  getSchema: vi.fn(),
  syncSchema: vi.fn(),
  runQuery: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ connectionClient: api, schemaClient: api, queryClient: api }));
// CodeMirror needs real layout, which jsdom doesn't have.
vi.mock('./SqlEditor', () => ({
  SqlEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="SQL" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));
// ECharts needs a canvas. This shows what would be drawn instead.
vi.mock('../../charts/EChart', () => ({ default: ({ label }: { label: string }) => <div role="img" aria-label={label} /> }));

const connection = {
  id: 'c1',
  name: 'Shop',
  host: 'db',
  port: 5432,
  database: 'shop',
  username: 'reader',
  sslMode: 2,
  syncState: SyncState.SUCCEEDED,
  syncError: '',
  syncedAt: timestampFromMs(0),
};

beforeEach(() => {
  api.listConnections
    .mockReset()
    .mockResolvedValue({ connections: [connection, { ...connection, id: 'c2', name: 'Warehouse' }] });
  api.getSchema.mockReset().mockResolvedValue({ tables: [] });
  api.runQuery.mockReset();
});

function renderPage(path = '/query') {
  return renderRoutes(
    [
      { path: '/query/:connectionId?', element: <QueryPage /> },
      { path: '/charts/:chartId', element: <SavedChartPage /> },
      { path: '*', element: <p>Elsewhere</p> },
    ],
    path,
  );
}

async function run(sql: string) {
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: sql } });
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
}

test('browses a schema', async () => {
  render(
    <MantineProvider env="test">
      <SchemaBrowser
        tables={[
          {
            id: 't1',
            schema: 'public',
            name: 'customers',
            kind: 'table',
            foreignKeys: [],
            comment: '',
            columns: [{ name: 'email', type: 'text', primaryKey: false, comment: '', nullable: true }],
          },
        ]}
      />
    </MantineProvider>,
  );
  fireEvent.click(await screen.findByText('customers'));
  expect(await screen.findByText('email')).toBeTruthy();
});

test('pointing at a ClickHouse table shows its engine, and what its primary key means', async () => {
  const id = { name: 'id', type: 'UInt64', primaryKey: true, comment: 'From the shop', nullable: false };
  render(
    <MantineProvider env="test">
      <SchemaBrowser
        tables={[
          { id: 't1', schema: 'shop', name: 'orders', kind: 'table', foreignKeys: [], comment: 'Every order', engine: 'ReplacingMergeTree', columns: [id] },
          { id: 't2', schema: 'public', name: 'people', kind: 'table', foreignKeys: [], comment: '', columns: [{ ...id, name: 'person', comment: '' }] },
        ]}
      />
    </MantineProvider>,
  );
  const orders = await screen.findByText('shop.orders');
  expect(orders.closest('[title]')!.getAttribute('title')).toBe('Every order\nReplacingMergeTree');
  fireEvent.click(orders);
  expect((await screen.findByText('id')).closest('[title]')!.getAttribute('title')).toBe(
    'From the shop\nPrimary key. ClickHouse sorts by it, and rows can share one.',
  );
  // Another database's primary key means what people expect.
  fireEvent.click(screen.getByText('people'));
  expect((await screen.findByText('person')).closest('[title]')).toBeNull();
});

test('says how many sampled documents have each field of a collection', async () => {
  const field = (name: string, seen: number) => ({ name, type: 'string', nullable: true, primaryKey: false, comment: '', seen });
  render(
    <MantineProvider env="test">
      <SchemaBrowser
        tables={[
          {
            id: 't1',
            schema: 'shop',
            name: 'orders',
            kind: 'table',
            comment: '',
            columns: [field('_id', 1), field('coupon', 0.4), field('refund', 0.002), field('note', 0.996)],
            foreignKeys: [],
          },
        ]}
      />
    </MantineProvider>,
  );
  fireEvent.click(await screen.findByText('shop.orders'));
  expect(await screen.findByText('In 40% of sampled documents')).toBeTruthy();
  expect(screen.getByText('In under 1% of sampled documents')).toBeTruthy();
  // A field in every document, or nearly, says nothing.
  expect(screen.getAllByText(/of sampled documents/)).toHaveLength(2);
});

test('the Connection tab shows the database’s schema', async () => {
  api.getSchema.mockResolvedValue({
    tables: [
      {
        id: 't1',
        schema: 'public',
        name: 'orders',
        comment: '',
        columns: [{ name: 'total', type: 'numeric', primaryKey: false, comment: '' }],
        foreignKeys: [],
      },
    ],
  });
  renderPage('/query/c1');
  // A new chart opens on its connection, between the chart's own settings and its visualization.
  const tabs = await screen.findAllByRole('tab');
  expect(tabs.map((tab) => tab.textContent)).toEqual(['Chart', 'Connection', 'Visualization', 'Filters', 'Analyze']);
  expect(screen.getByRole('tab', { name: 'Connection' }).getAttribute('aria-selected')).toBe('true');

  expect((screen.getByRole('combobox', { name: 'Database' }) as HTMLInputElement).value).toBe('Shop');
  fireEvent.click(await screen.findByText('orders'));
  expect(await screen.findByText('total')).toBeTruthy();
  // Nothing about syncing: the Connections page has that.
  expect(screen.queryByText('Synced')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Refresh schema' })).toBeNull();
});

test('by the database’s title, a quiet icon says when queries are recorded', async () => {
  const { connections } = await api.listConnections();
  renderPage('/query/c1');
  expect(await screen.findByRole('combobox', { name: 'Database' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Admins can see the queries you run' })).toBeNull();
  cleanup();

  api.listConnections.mockResolvedValue({ connections, queriesRecorded: true });
  renderPage('/query/c1');
  const icon = await screen.findByRole('button', { name: 'Admins can see the queries you run' });
  // The words show only when someone looks for them.
  expect(screen.queryByText('Admins can see the queries you run')).toBeNull();
  fireEvent.focus(icon);
  expect(await screen.findByText('Admins can see the queries you run')).toBeTruthy();
});

test('searching marks what matches, and opens tables found by a column', async () => {
  const column = (name: string) => ({ name, type: 'text', primaryKey: false, comment: '', nullable: true });
  render(
    <MantineProvider env="test">
      <SchemaBrowser
        tables={[
          { id: 't1', schema: 'public', name: 'orders', kind: 'table', foreignKeys: [], comment: '', columns: [column('total')] },
          { id: 't2', schema: 'public', name: 'totals', kind: 'view', foreignKeys: [], comment: '', columns: [column('day')] },
          { id: 't3', schema: 'public', name: 'shops', kind: 'table', foreignKeys: [], comment: '', columns: [column('city')] },
        ]}
      />
    </MantineProvider>,
  );
  fireEvent.change(screen.getByLabelText('Find a table or column'), { target: { value: 'TOT' } });
  // The marks split names up, so they're matched whole.
  const named = (name: string) => (_: string, element: Element | null) =>
    element?.tagName === 'P' && element.textContent === name;
  // Found by its column, so it's open with the column showing.
  expect(await screen.findByText(named('total'))).toBeTruthy();
  // Found by its own name, so it stays closed.
  expect(screen.queryByText('day')).toBeNull();
  expect(screen.queryByText('shops')).toBeNull();
  expect([...document.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['tot', 'tot']);

  fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
  await waitFor(() => expect(screen.queryByText(named('total'))).toBeNull());
});

test('a search opens at most 10 tables, however many it finds by a column', async () => {
  const tables = Array.from({ length: 12 }, (_, i) => ({
    id: `t${i}`,
    schema: 'public',
    name: `table_${i}`,
    kind: 'table' as const,
    foreignKeys: [],
    comment: '',
    columns: [{ name: 'customer_id', type: 'uuid', primaryKey: false, comment: '', nullable: true }],
  }));
  render(
    <MantineProvider env="test">
      <SchemaBrowser tables={tables} />
    </MantineProvider>,
  );
  fireEvent.change(screen.getByLabelText('Find a table or column'), { target: { value: 'cust' } });
  await waitFor(() => expect(document.querySelectorAll('[data-level="2"]')).toHaveLength(10));
  expect(screen.getAllByRole('treeitem', { expanded: false })).toHaveLength(2);
});

test('tells null apart from empty text and warns about missing rows', async () => {
  api.runQuery.mockResolvedValue({
    outcome: {
      case: 'result',
      value: {
        columns: [
          { name: 'a', type: 'int8' },
          { name: 'b', type: 'text' },
        ],
        rows: [{ values: [{ text: '9007199254740993' }, {}] }, { values: [{ text: '1' }, { text: '' }] }],
        truncated: true,
        durationMs: 12n,
      },
    },
  });
  renderPage();
  await run('SELECT 1');
  expect(await screen.findByText('9007199254740993')).toBeTruthy();
  expect(screen.getAllByText('null')).toHaveLength(1);
  // The explanation waits in a tooltip.
  const warning = screen.getByText('More than 2 rows returned');
  expect(screen.queryByText(/Glint only loads/)).toBeNull();
  fireEvent.mouseEnter(warning.parentElement!);
  expect(await screen.findByText(/^Glint only loads the first 2 rows of this result\./)).toBeTruthy();
  expect(api.runQuery.mock.calls[0]![0]).toEqual({ connectionId: 'c1', query: 'SELECT 1' });
});

test('says what’s defined about the tables that the SQL read, with links', async () => {
  const defined = (id: string, name: string, conditionNotFound = false) => ({ id, name, meaning: `What ${name} means`, conditionNotFound });
  const result = { case: 'result', value: { columns: [{ name: 'n', type: 'int8' }], rows: [], truncated: false, durationMs: 1n } };
  api.runQuery.mockResolvedValueOnce({ outcome: result, context: [defined('e1', 'Customer', true), defined('e2', 'Net sales')] });
  renderPage('/query/c1');
  await run('SELECT count(*) FROM companies');
  const hint = await screen.findByRole('note', { name: 'Context for these tables' });
  expect(hint.textContent).toBe('Glint didn’t find the condition for Customer in this SQL. Also defined for these tables: Net sales.');
  expect(screen.getByRole('link', { name: 'Customer' }).getAttribute('href')).toBe('/context/e1');

  api.runQuery.mockResolvedValueOnce({ outcome: result, context: [] });
  await run('SELECT 1');
  await waitFor(() => expect(screen.queryByRole('note')).toBeNull());
});

test('shows where a query went wrong', async () => {
  api.runQuery.mockResolvedValue({
    outcome: { case: 'error', value: { message: 'no such table', detail: '', hint: 'Look again', position: 15 } },
  });
  renderPage();
  await run('SELECT *\nFROM missing');
  expect(await screen.findByText('no such table')).toBeTruthy();
  expect(screen.getByText('Line 2, column 6')).toBeTruthy();
  expect(screen.getByText('Hint: Look again')).toBeTruthy();
});

test('cancels a running query', async () => {
  let signal: AbortSignal | undefined;
  api.runQuery.mockImplementation(
    (_request: unknown, options: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        signal = options.signal;
        signal.addEventListener('abort', () => reject(new ConnectError('', Code.Canceled)));
      }),
  );
  renderPage();
  await run('SELECT pg_sleep(60)');
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  expect(await screen.findByText('Query cancelled.')).toBeTruthy();
  await waitFor(() => expect(signal?.aborted).toBe(true));
});

const oneRow = (text: string) => ({
  outcome: {
    case: 'result',
    value: {
      columns: [{ name: 'a', type: 'text' }],
      rows: [{ values: [{ text }] }],
      truncated: false,
      durationMs: 80n,
    },
  },
});

test('keeps the last results until the next ones arrive', async () => {
  api.runQuery.mockResolvedValueOnce(oneRow('old'));
  renderPage();
  await run('SELECT 1');
  expect(await screen.findByText('old')).toBeTruthy();

  let finish!: (response: unknown) => void;
  api.runQuery.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await run('SELECT 2');
  await screen.findByRole('button', { name: 'Cancel' });
  expect(screen.getByText('old')).toBeTruthy();
  finish(oneRow('new'));
  expect(await screen.findByText('new')).toBeTruthy();
  expect(screen.queryByText('old')).toBeNull();
});

test('switching database keeps the SQL and clears the results', async () => {
  api.runQuery.mockResolvedValue(oneRow('from the shop'));
  renderPage();
  await run('SELECT 1');
  await screen.findByText('from the shop');
  fireEvent.click(screen.getByRole('tab', { name: 'Connection' }));
  fireEvent.click(screen.getByRole('combobox', { name: 'Database' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Warehouse' }));
  await waitFor(() => expect(screen.queryByText('from the shop')).toBeNull());
  expect((screen.getByLabelText('SQL') as HTMLTextAreaElement).value).toBe('SELECT 1');
  expect(api.runQuery).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  await waitFor(() => expect(api.runQuery.mock.calls[1]![0]).toEqual({ connectionId: 'c2', query: 'SELECT 1' }));
});

test('runs a query while the SQL is hidden', async () => {
  api.runQuery.mockResolvedValue(oneRow('found'));
  renderPage();
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: 'SELECT 1' } });
  const toggle = screen.getByRole('button', { name: 'SQL editor' });
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'));
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  expect(await screen.findByText('found')).toBeTruthy();
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('true'));
});

test('⌘ or Ctrl + Enter runs from anywhere, such as with the SQL hidden', async () => {
  api.runQuery.mockResolvedValue(oneRow('found'));
  renderPage();
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: 'SELECT 1' } });
  const toggle = screen.getByRole('button', { name: 'SQL editor' });
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'));
  // jsdom has no Mac keyboard, so ⌘ is Ctrl here.
  fireEvent.keyDown(document.body, { key: 'Enter', code: 'Enter', ctrlKey: true });
  expect(await screen.findByText('found')).toBeTruthy();
  expect(api.runQuery).toHaveBeenCalledTimes(1);
});

const table = (columns: [name: string, type: string][], ...rows: string[][]) => ({
  outcome: {
    case: 'result',
    value: {
      columns: columns.map(([name, type]) => ({ name, type })),
      rows: rows.map((row) => ({ values: row.map((text) => ({ text })) })),
      truncated: false,
      durationMs: 1n,
    },
  },
});

describe('the chart view', () => {
  const cities = table([['city', 'text'], ['total', 'int8']], ['Oslo', '1'], ['Rome', '2']);
  const months = table([['month', 'date'], ['paid', 'int8']], ['2026-01-01', '1'], ['2026-02-01', '2']);
  const showChart = () => fireEvent.click(screen.getByRole('radio', { name: 'Visualize' }));

  test('suggests a chart for each result until the user changes it', async () => {
    api.runQuery.mockResolvedValueOnce(cities);
    renderPage();
    await run('SELECT 1');
    await screen.findByText('Oslo');
    showChart();
    expect(await screen.findByRole('img', { name: /^A bar chart of total by city/ })).toBeTruthy();
    expect(api.runQuery).toHaveBeenCalledTimes(1);

    api.runQuery.mockResolvedValueOnce(months);
    await run('SELECT 2');
    expect(await screen.findByRole('img', { name: /^A line chart of paid by month/ })).toBeTruthy();

    // One section is open at a time, and X axis is first.
    fireEvent.click(screen.getByRole('tab', { name: 'Visualization' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Series' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Bars' }));
    expect(await screen.findByRole('img', { name: /^A bar chart of paid by month/ })).toBeTruthy();

    // There's no switch to JSON on this page.
    expect(screen.queryByRole('radio', { name: 'JSON' })).toBeNull();

    // The user's chart is kept, and names the columns that are gone.
    api.runQuery.mockResolvedValueOnce(cities);
    await run('SELECT 3');
    expect((await screen.findAllByText(/The result has no column named "month"/)).length).toBeGreaterThan(0);
  });

  test('offers to count a distribution’s values in the SQL when there are more rows than Glint loads', async () => {
    const cutOff = (...columns: [string, string][]) => {
      const answer = table(columns, ...Array.from({ length: 30 }, (_, i) => columns.map((_, j) => String(j ? 500 : i))));
      answer.outcome.value.truncated = true;
      return answer;
    };
    const total: [string, string] = ['total', 'int4'];
    api.runQuery.mockResolvedValueOnce(cutOff(total));
    renderPage();
    await run('SELECT total FROM orders');
    showChart();
    expect(await screen.findByRole('img', { name: /^A distribution of 30 values of total/ })).toBeTruthy();
    expect(screen.getByText('This shows only the first 30 rows')).toBeTruthy();
    // It's said once: by the callout, and not by the chart as well.
    expect(screen.queryByText(/^This shows only the first 30 rows\./)).toBeNull();
    // Nothing has changed or run by itself.
    expect(api.runQuery).toHaveBeenCalledTimes(1);

    // With other SQL in the editor, the button would count something else.
    const editor = screen.getByLabelText<HTMLTextAreaElement>('SQL');
    fireEvent.change(editor, { target: { value: 'SELECT total FROM refunds' } });
    const button = () => screen.getByRole('button', { name: 'Count in the SQL' });
    expect(button().getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button());
    expect(editor.value).toBe('SELECT total FROM refunds');
    fireEvent.change(editor, { target: { value: 'SELECT total FROM orders' } });

    const counted = table([total, ['count', 'int8']], ['1', '20000'], ['2', '30000']);
    api.runQuery.mockResolvedValueOnce(counted);
    fireEvent.click(button());
    // What runs is what the editor shows.
    expect(editor.value).toContain('SELECT total, count(*) AS count\nFROM (\n  SELECT total FROM orders\n) AS q');
    expect(await screen.findByRole('img', { name: /^A distribution of 50,000 values of total/ })).toBeTruthy();
    expect(api.runQuery.mock.lastCall![0]).toMatchObject({ query: editor.value });
    expect(screen.queryByText(/^This shows only/)).toBeNull();

    // With the old SQL back, as after an undo, each row counts as one again. Doing it again counts them again.
    const after = editor.value;
    const rerun = (sql: string, answer: ReturnType<typeof table>) => {
      api.runQuery.mockResolvedValueOnce(answer);
      fireEvent.change(editor, { target: { value: sql } });
      fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    };
    rerun('SELECT total FROM orders', cutOff(total));
    expect(await screen.findByRole('img', { name: /^A distribution of 30 values of total/ })).toBeTruthy();
    rerun(after, counted);
    expect(await screen.findByRole('img', { name: /^A distribution of 50,000 values of total/ })).toBeTruthy();
    // But a count column that's only renamed is a mistake, and counting its rows would draw the wrong shape.
    rerun(after.replace('AS count', 'AS n'), table([total, ['n', 'int8']], ['1', '20000'], ['2', '30000']));
    expect(await screen.findAllByText(/To count each row as one, clear the count column/)).not.toHaveLength(0);
    rerun(after, counted);
    await waitFor(() => expect(screen.queryAllByText(/clear the count column/)).toHaveLength(0));

    // Counted already, and still too many: wrapping it again wouldn't help.
    api.runQuery.mockResolvedValueOnce(cutOff(total, ['count', 'int8']));
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText(/round\(total\)/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Count in the SQL' })).toBeNull();
  });

  test('counts in the SQL of the kind of database it runs on', async () => {
    api.listConnections.mockResolvedValue({ connections: [{ ...connection, kind: ConnectionKind.BIGQUERY }] });
    const answer = table([['order', 'int64']], ...Array.from({ length: 30 }, (_, i) => [String(i)]));
    answer.outcome.value.truncated = true;
    api.runQuery.mockResolvedValue(answer);
    renderPage();
    await run('SELECT `order` FROM shop.orders # all of them');
    showChart();
    fireEvent.click(await screen.findByRole('button', { name: 'Count in the SQL' }));
    // In double quotes it would be the same text on every row.
    expect(screen.getByLabelText<HTMLTextAreaElement>('SQL').value).toContain('SELECT `order`, count(*) AS count');
  });

  test('says when values can’t be counted in the SQL for them', async () => {
    const answer = table([['total', 'int4']], ...Array.from({ length: 30 }, (_, i) => [String(i)]));
    answer.outcome.value.truncated = true;
    api.runQuery.mockResolvedValueOnce(answer);
    renderPage();
    await run('SELECT 1; SELECT 2');
    showChart();
    expect(await screen.findByText(/count each value in the SQL/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Count in the SQL' })).toBeNull();
  });

  test('shows results with nothing to draw as a table, and explains no rows', async () => {
    api.runQuery.mockResolvedValueOnce(table([['name', 'text']], ['Ada']));
    renderPage();
    await run('SELECT 1');
    await screen.findByText('Ada');
    showChart();
    // With no numbers to draw, the chart starts as a table of every column.
    expect(await screen.findByRole('table', { name: 'Table' })).toBeTruthy();

    api.runQuery.mockResolvedValueOnce(table([['city', 'text'], ['total', 'int8']]));
    await run('SELECT 2');
    expect(await screen.findByText(/The query returned no rows/)).toBeTruthy();
  });
});

test('counts whole characters when locating an error', () => {
  expect(locate("SELECT '🙂', x", 13)).toEqual({ line: 1, column: 13 });
  expect(locate('SELECT 1', 0)).toBeNull();
});

test('shows a row of totals under the results, without counting it', async () => {
  const row = (...values: (string | undefined)[]) => ({ values: values.map((text) => ({ text })) });
  api.runQuery.mockResolvedValue({
    outcome: {
      case: 'result',
      value: {
        columns: [
          { name: 'city', type: 'string' },
          { name: 'n', type: 'uint64' },
        ],
        rows: [row('Jeddah', '2'), row('Riyadh', '3')],
        totals: row('', '5'),
        truncated: false,
        durationMs: 5n,
      },
    },
    context: [],
  });
  renderPage();
  await run('SELECT city, count() AS n FROM orders GROUP BY city WITH TOTALS');
  await screen.findByText('Totals');
  expect(screen.getAllByRole('row').slice(1).map((r) => r.textContent)).toEqual(['Jeddah2', 'Riyadh3', 'Totals', '5']);
});
