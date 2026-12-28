import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { SyncState } from '../../gen/glint/v1/connection_pb';
import { TableKind } from '../../gen/glint/v1/schema_pb';
import { Role } from '../../gen/glint/v1/session_pb';
import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { fetchCurrentUser } from '../session/sessionSlice';
import { SchemaPage } from './SchemaPage';

const api = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  listConnections: vi.fn(),
  getSchema: vi.fn(),
  syncSchema: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ connectionClient: api, schemaClient: api, sessionClient: api }));

const connection = {
  id: 'c1',
  name: 'Shop',
  syncState: SyncState.SUCCEEDED,
  syncError: '',
  syncedAt: timestampFromMs(Date.now() - 5 * 60_000),
};
const column = (name: string, more = {}) => ({ name, type: 'integer', nullable: false, primaryKey: false, comment: '', ...more });
const table = (name: string, more = {}) => ({
  id: name,
  schema: 'public',
  name,
  kind: TableKind.TABLE,
  comment: '',
  engine: '',
  columns: [column('id', { primaryKey: true })],
  foreignKeys: [],
  ...more,
});
const customers = table('customers', { columns: [column('id', { primaryKey: true }), column('email', { nullable: true, comment: 'Unique' })] });
const orders = table('orders', {
  columns: [column('id', { primaryKey: true }), column('customer_id')],
  foreignKeys: [
    { name: 'k', columns: ['customer_id'], targetSchema: 'public', targetTable: 'customers', targetColumns: ['id'] },
  ],
});

beforeEach(() => {
  api.listConnections.mockReset().mockResolvedValue({ connections: [connection, { ...connection, id: 'c2', name: 'Warehouse' }] });
  api.getSchema.mockReset().mockResolvedValue({ tables: [customers, orders, table('settings', { schema: 'app' })] });
  api.syncSchema.mockReset().mockResolvedValue({});
});

async function open(path = '/schema/c1', role = Role.ADMIN) {
  api.getCurrentUser.mockResolvedValue({ user: { id: 'u1', name: 'Ada', email: 'ada@example.com', role } });
  const store = createStore();
  await store.dispatch(fetchCurrentUser());
  return renderRoutes(
    [
      { path: '/schema/:connectionId?', element: <SchemaPage /> },
      { path: '*', element: <p>Elsewhere</p> },
    ],
    path,
    store,
  );
}

const tableButton = (name: string) => screen.findByRole('button', { name: new RegExp(`^${name}`) });

test('a reference leads to its table, though the search left it out', async () => {
  const { router } = await open('/schema');
  await waitFor(() => expect(router.state.location.pathname).toBe('/schema/c1'));
  expect(await screen.findByText('3 tables')).toBeTruthy();

  fireEvent.change(screen.getByLabelText('Find a table or column'), { target: { value: 'customer_id' } });
  const columns = await screen.findByRole('table', { name: 'Columns of orders' });
  expect(await screen.findByText('1 of 3 tables')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^customers/ })).toBeNull();

  fireEvent.click(within(columns).getByRole('link', { name: 'customers.id' }));
  expect((await tableButton('customers')).getAttribute('aria-expanded')).toBe('true');
  expect(router.state.location.search).toBe('?table=public.customers');
  expect(document.activeElement).toBe(await tableButton('customers'));
  expect((screen.getByLabelText('Find a table or column') as HTMLInputElement).value).toBe('');
  const email = within(await screen.findByRole('table', { name: 'Columns of customers' })).getByRole('row', { name: /email/ });
  expect(within(email).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['email', 'integer', 'Yes', 'Unique']);
  // And what refers to it leads back.
  expect(screen.getByRole('link', { name: 'orders.customer_id' }).getAttribute('href')).toBe('/schema/c1?table=public.orders');
});

test('an address with a table opens it, and closing it takes it out', async () => {
  const { router } = await open('/schema/c1?table=app.settings');
  const settings = await tableButton('app.settings');
  await waitFor(() => expect(settings.getAttribute('aria-expanded')).toBe('true'));
  fireEvent.click(settings);
  await waitFor(() => expect(router.state.location.search).toBe(''));
  expect(settings.getAttribute('aria-expanded')).toBe('false');
});

test('all of a large schema can be listed, a part at a time', async () => {
  api.getSchema.mockResolvedValue({ tables: Array.from({ length: 450 }, (_, i) => table(`t${String(i).padStart(3, '0')}`)) });
  await open();
  expect(await screen.findByText('Showing 200 of 450')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show 200 more' }));
  fireEvent.click(screen.getByRole('button', { name: 'Show 50 more' }));
  expect(await tableButton('t449')).toBeTruthy();
  expect(screen.queryByText(/^Showing/)).toBeNull();
}, 20_000);

test('an admin can refresh a schema, and others only see how old it is', async () => {
  await open();
  expect(await screen.findByText('Refreshed 5 min ago')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh schema' }));
  await waitFor(() => expect(api.syncSchema).toHaveBeenCalledWith({ connectionId: 'c1' }));
});

test('an Editor can’t refresh a schema', async () => {
  await open('/schema/c1', Role.EDITOR);
  expect(await screen.findByText('Refreshed 5 min ago')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Refresh schema' })).toBeNull();
});

test('after a failed refresh, the last schema stays, with a warning', async () => {
  api.listConnections.mockResolvedValue({
    connections: [{ ...connection, syncState: SyncState.FAILED, syncError: 'Glint couldn’t reach db.' }],
  });
  await open();
  expect(await screen.findByText(/may be out of date/)).toBeTruthy();
  expect(await tableButton('orders')).toBeTruthy();
});

test('a schema that was never read says why, and can be tried again', async () => {
  api.listConnections.mockResolvedValue({
    connections: [{ ...connection, syncState: SyncState.FAILED, syncError: 'Glint couldn’t reach db.', syncedAt: undefined }],
  });
  await open();
  expect(await screen.findByText('Glint couldn’t reach db.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(api.syncSchema).toHaveBeenCalledOnce());
});

test('a connection the user can’t query is never swapped for another', async () => {
  await open('/schema/other', Role.EDITOR);
  expect(await screen.findByText('This database isn’t here')).toBeTruthy();
  expect(api.getSchema).not.toHaveBeenCalled();
});

test('someone with no connections is told what to do', async () => {
  api.listConnections.mockResolvedValue({ connections: [] });
  await open('/schema', Role.EDITOR);
  expect(await screen.findByText(/Ask an admin for Can query on one/)).toBeTruthy();
});

test('Viewers are told why they see no schemas', async () => {
  await open('/schema/c1', Role.VIEWER);
  expect(await screen.findByText('Viewers don’t see schemas')).toBeTruthy();
  expect(api.getSchema).not.toHaveBeenCalled();
});
