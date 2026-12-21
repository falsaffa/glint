import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { SyncState } from '../../gen/glint/v1/connection_pb';
import { renderRoutes } from '../../test-utils';
import { ConnectionFormPage } from './ConnectionFormPage';
import { ConnectionsPage } from './ConnectionsPage';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  deleteConnection: vi.fn(),
  countCharts: vi.fn(),
  updateConnection: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ connectionClient: api, schemaClient: api, chartClient: api }));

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
        timeZone: 'America/New_York',
        syncState: SyncState.SUCCEEDED,
        syncError: '',
        syncedAt: timestampFromMs(0),
      },
    ],
  });
  api.countCharts.mockReset();
});

test('says how many charts use a connection before deleting it', async () => {
  api.countCharts.mockResolvedValue({ count: 3n });
  renderRoutes([{ path: '*', element: <ConnectionsPage /> }], '/connections');
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  const dialog = await screen.findByRole('dialog', { name: 'Delete Shop?' });
  expect(await within(dialog).findByText(/3 saved charts use this connection/)).toBeTruthy();
  expect(api.countCharts).toHaveBeenCalledWith({ connectionId: 'c1' });
});

test('says nothing about charts when none use it', async () => {
  api.countCharts.mockResolvedValue({ count: 0n });
  renderRoutes([{ path: '*', element: <ConnectionsPage /> }], '/connections');
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  const dialog = await screen.findByRole('dialog', { name: 'Delete Shop?' });
  await Promise.resolve();
  expect(within(dialog).queryByText(/saved chart/)).toBeNull();
});

test('keeps and changes the time zone', async () => {
  api.updateConnection.mockReset().mockResolvedValue({});
  renderRoutes([{ path: '/connections/:connectionId', element: <ConnectionFormPage /> }], '/connections/c1');
  const field = await screen.findByRole('combobox', { name: 'Time zone' });
  expect((field as HTMLInputElement).value).toBe('America/New_York');

  fireEvent.click(field);
  fireEvent.click(await screen.findByRole('option', { name: 'Asia/Tokyo' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await vi.waitFor(() =>
    expect(api.updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ timeZone: 'Asia/Tokyo' }) }),
    ),
  );
});
