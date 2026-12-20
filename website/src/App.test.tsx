import { Code, ConnectError } from '@connectrpc/connect';
import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { beforeEach, expect, test, vi } from 'vitest';

import { App } from './App';
import { createStore } from './store';

const api = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  signOut: vi.fn(),
  getStatus: vi.fn(),
  listSignInProviders: vi.fn(),
  listConnections: vi.fn(),
}));
vi.mock('./api/clients', () => ({
  connectionClient: api,
  queryClient: api,
  schemaClient: api,
  sessionClient: api,
  statusClient: api,
}));
vi.mock('./api/signIn', async (original) => ({
  ...(await original<typeof import('./api/signIn')>()),
  listSignInProviders: api.listSignInProviders,
}));

const user = { id: '1', email: 'tess@example.com', name: 'Tess Ting' };

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  api.getCurrentUser.mockReset().mockRejectedValue(new ConnectError('', Code.Unauthenticated));
  api.signOut.mockReset().mockResolvedValue({});
  api.getStatus.mockReset().mockResolvedValue({ databaseOk: true, queueOk: true });
  api.listConnections.mockReset().mockResolvedValue({ connections: [] });
  api.listSignInProviders.mockReset().mockResolvedValue([{ name: 'pocketid', label: 'PocketID' }]);
});

vi.mock('./features/playground/ChartPlayground', () => ({ default: () => <p>Playground</p> }));

function renderApp(path = '/') {
  render(
    <Provider store={createStore()}>
      <MantineProvider env="test">
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </MantineProvider>
    </Provider>,
  );
}

test('offers the configured providers when signed out', async () => {
  renderApp();
  const link = await screen.findByRole('link', { name: 'Sign in with PocketID' });
  expect(link.getAttribute('href')).toBe('/auth/pocketid/login');
});

test('explains a denied sign-in', async () => {
  window.history.replaceState(null, '', '/?sign_in_error=denied');
  renderApp();
  expect(await screen.findByText(/doesn't have access to Glint/)).toBeTruthy();
});

test('signs out', async () => {
  api.getCurrentUser.mockResolvedValue({ user });
  renderApp();
  fireEvent.click(await screen.findByRole('button', { name: 'Tess Ting' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
  expect(await screen.findByText('Sign in to continue')).toBeTruthy();
  expect(api.signOut).toHaveBeenCalledOnce();
});

test('says so when the server is unreachable', async () => {
  api.getCurrentUser.mockRejectedValue(new Error('network'));
  renderApp();
  expect(await screen.findByText("Can't reach the Glint server")).toBeTruthy();
});

test('opens the playground without a session or any API call', async () => {
  renderApp('/playground/charts');
  expect(await screen.findByText('Playground')).toBeTruthy();
  for (const call of Object.values(api)) {
    expect(call).not.toHaveBeenCalled();
  }
});
