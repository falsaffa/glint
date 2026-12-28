import { Code, ConnectError } from '@connectrpc/connect';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { App } from './App';
import { Role } from './gen/glint/v1/session_pb';
import { renderRoutes } from './test-utils';
import { FolderAccess } from './gen/glint/v1/folder_pb';

const api = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  signOut: vi.fn(),
  getStatus: vi.fn(),
  listSignInProviders: vi.fn(),
  listConnections: vi.fn(),
  listFolders: vi.fn(),
  listShared: vi.fn(() => Promise.resolve({ items: [] as object[] })),
  createDashboard: vi.fn(),
  getDashboard: vi.fn(),
  getChartColors: vi.fn(),
  describeAuthorization: vi.fn(),
}));
vi.mock('./api/clients', () => ({
  appClient: api,
  chartClient: api,
  connectionClient: api,
  dashboardClient: api,
  folderClient: api,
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
  api.getChartColors.mockReset().mockResolvedValue({});
  api.listSignInProviders.mockReset().mockResolvedValue([{ name: 'acme', label: 'Acme SSO' }]);
});

vi.mock('./features/playground/ChartGallery', () => ({ default: () => <p>Gallery</p> }));
vi.mock('./features/playground/ChartPlayground', () => ({ default: () => <p>Playground</p> }));

function renderApp(path = '/') {
  return renderRoutes([{ path: '*', element: <App /> }], path);
}

test('offers the configured providers when signed out', async () => {
  renderApp();
  const link = await screen.findByRole('link', { name: 'Sign in with Acme SSO' });
  expect(link.getAttribute('href')).toBe('/auth/oidc/acme/login');
});

test('without an identity provider, offers only passkeys', async () => {
  api.listSignInProviders.mockResolvedValue([]);
  renderApp();
  expect(await screen.findByRole('button', { name: 'Sign in with a passkey' })).toBeTruthy();
  await waitFor(() => expect(screen.queryByLabelText('Loading sign-in options')).toBeNull());
  expect(screen.queryAllByRole('link')).toEqual([]);
});

test('explains a denied sign-in', async () => {
  window.history.replaceState(null, '', '/?sign_in_error=denied');
  renderApp();
  expect(await screen.findByText(/doesn't have access to Glint/)).toBeTruthy();
});

test('back from signing in with the provider, Glint opens the page they were on', async () => {
  // The provider always comes back to /.
  sessionStorage.setItem('glint.signInReturn', '/apps/authorize?client_id=unknown');
  api.getCurrentUser.mockResolvedValue({ user });
  api.describeAuthorization.mockRejectedValue(new ConnectError('Glint doesn’t know this app.', Code.InvalidArgument));
  renderApp();
  expect(await screen.findByText("This app can't connect")).toBeTruthy();
  expect(api.describeAuthorization).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem('glint.signInReturn')).toBeNull();
});

test('signs out', async () => {
  api.getCurrentUser.mockResolvedValue({ user });
  renderApp();
  // The user's initials stand for them.
  const account = await screen.findByRole('button', { name: 'Tess Ting' });
  expect(account.textContent).toBe('TT');
  fireEvent.click(account);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
  expect(await screen.findByText('Sign in to continue')).toBeTruthy();
  expect(api.signOut).toHaveBeenCalledOnce();
});

test('the account menu’s Theme item chooses light, dark, or the system theme', async () => {
  api.getCurrentUser.mockResolvedValue({ user });
  renderApp();
  const choose = async (label: string) => {
    fireEvent.click(await screen.findByRole('button', { name: 'Tess Ting' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Theme/ }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: label }));
    await waitFor(() => expect(screen.queryByRole('menuitemradio', { name: label })).toBeNull());
  };
  await choose('Dark');
  expect(document.documentElement.getAttribute('data-mantine-color-scheme')).toBe('dark');
  expect(localStorage.getItem('mantine-color-scheme-value')).toBe('dark');
  await choose('Light');
  expect(document.documentElement.getAttribute('data-mantine-color-scheme')).toBe('light');
  // The Theme item says what's chosen.
  fireEvent.click(screen.getByRole('button', { name: 'Tess Ting' }));
  expect((await screen.findByRole('menuitem', { name: /^Theme/ })).textContent).toContain('Light');
  fireEvent.click(screen.getByRole('button', { name: 'Tess Ting' }));
  await waitFor(() => expect(screen.queryByRole('menuitem', { name: /^Theme/ })).toBeNull());
  await choose('System');
  expect(localStorage.getItem('mantine-color-scheme-value')).toBe('auto');
});

test('says so when the server is unreachable', async () => {
  api.getCurrentUser.mockRejectedValue(new Error('network'));
  renderApp();
  expect(await screen.findByText("Can't reach the Glint server")).toBeTruthy();
});

test('waits for the organization’s chart colors, but not if they can’t be had', async () => {
  api.getCurrentUser.mockResolvedValue({ user });
  let fail: (error: Error) => void = () => {};
  api.getChartColors.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  renderApp();
  await waitFor(() => expect(api.getChartColors).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole('button', { name: 'Tess Ting' })).toBeNull();
  fail(new Error('offline'));
  expect(await screen.findByRole('button', { name: 'Tess Ting' })).toBeTruthy();
});

test.each([
  ['/playground/charts', 'Gallery'],
  ['/playground/charts/pie', 'Playground'],
])('opens %s without a session or any API call', async (address, page) => {
  renderApp(address);
  expect(await screen.findByText(page)).toBeTruthy();
  for (const call of Object.values(api)) {
    expect(call).not.toHaveBeenCalled();
  }
});

test('opens the design playground without a session or any API call', async () => {
  renderApp('/playground/design');
  expect(await screen.findByRole('heading', { name: 'Design playground' })).toBeTruthy();
  for (const call of Object.values(api)) {
    expect(call).not.toHaveBeenCalled();
  }
});

test('the header has Browse but no Query tab, and New makes a chart or a dashboard', async () => {
  api.getCurrentUser.mockResolvedValue({ user: { ...user, role: Role.EDITOR } });
  api.listConnections.mockResolvedValue({
    connections: [{ id: 'c1', name: 'Shop', host: 'db', port: 5432, database: 'shop', username: 'reader' }],
  });
  api.listFolders.mockResolvedValue({
    folders: [
      { id: 'm', name: 'My Folder', parentId: '', private: true, myFolder: true, access: FolderAccess.ADMIN },
      { id: 'f', name: 'Finance', parentId: '', private: false, myFolder: false, access: FolderAccess.ADMIN },
    ],
  });
  api.createDashboard.mockResolvedValue({ dashboard: { id: 'd1' } });
  api.getDashboard.mockReturnValue(new Promise(() => {}));
  const { router } = renderApp('/status');
  const nav = await screen.findByRole('navigation', { name: 'Main' });
  expect(within(nav).queryByRole('link', { name: 'Query' })).toBeNull();
  expect(within(nav).getByRole('link', { name: 'Browse' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'New' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Chart' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/query'));

  fireEvent.click(screen.getByRole('button', { name: 'New' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Dashboard' }));
  const dialog = await screen.findByRole('dialog', { name: 'New dashboard' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'Sales' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create dashboard' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/d1'));
  // Away from a folder, it goes in My Folder.
  expect(api.createDashboard).toHaveBeenCalledWith({
    folderId: 'm',
    input: { name: 'Sales', description: '', charts: [] },
  });
});

test('the header has Settings for admins, in place of Connections and Status', async () => {
  api.getCurrentUser.mockResolvedValue({ user: { ...user, role: Role.ADMIN } });
  api.listFolders.mockResolvedValue({ folders: [] });
  renderApp('/browse');
  const nav = await screen.findByRole('navigation', { name: 'Main' });
  expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Home', 'Browse', 'Schema', 'Context', 'Settings']);
});

test('the header has no Settings for anyone else', async () => {
  api.getCurrentUser.mockResolvedValue({ user: { ...user, role: Role.EDITOR } });
  api.listFolders.mockResolvedValue({ folders: [] });
  renderApp('/browse');
  const nav = await screen.findByRole('navigation', { name: 'Main' });
  expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Home', 'Browse', 'Schema', 'Context']);
});

test('Viewers have no Schema in the header, since they can’t query a connection', async () => {
  api.getCurrentUser.mockResolvedValue({ user: { ...user, role: Role.VIEWER } });
  api.listFolders.mockResolvedValue({ folders: [] });
  renderApp('/browse');
  const nav = await screen.findByRole('navigation', { name: 'Main' });
  expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Home', 'Browse', 'Context']);
});

test('the header marks Browse while in it, but not while a chart is open', async () => {
  api.getCurrentUser.mockResolvedValue({ user: { ...user, role: Role.EDITOR } });
  api.listFolders.mockResolvedValue({ folders: [] });
  api.listConnections.mockResolvedValue({ connections: [] });
  const { router } = renderApp('/browse');
  const nav = await screen.findByRole('navigation', { name: 'Main' });
  const browse = within(nav).getByRole('link', { name: 'Browse' });
  expect(browse.getAttribute('aria-current')).toBe('page');

  await act(() => router.navigate('/query'));
  // A chart isn't in Browse: its page has its own way back, to its folder.
  await waitFor(() => expect(browse.getAttribute('aria-current')).toBeNull());
});

test('the header has Home, marked only while there', async () => {
  api.getCurrentUser.mockResolvedValue({ user: { ...user, role: Role.EDITOR } });
  api.listFolders.mockResolvedValue({ folders: [] });
  const { router } = renderApp('/browse');
  const home = within(await screen.findByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Home' });
  expect(home.getAttribute('aria-current')).toBeNull();
  fireEvent.click(home);
  await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  expect(home.getAttribute('aria-current')).toBe('page');
  expect(await screen.findByRole('heading', { level: 1, name: /, Tess$/ })).toBeTruthy();
});

test('New › Chart says why it’s off when there’s no database to query', async () => {
  api.getCurrentUser.mockResolvedValue({ user: { ...user, role: Role.EDITOR } });
  api.listFolders.mockResolvedValue({ folders: [] });
  renderApp('/browse');
  fireEvent.click(await screen.findByRole('button', { name: 'New' }));
  const chart = await screen.findByRole('menuitem', { name: 'Chart' });
  expect(chart.hasAttribute('data-disabled')).toBe(true);
  fireEvent.mouseEnter(chart);
  expect(await screen.findByText(/Ask an admin for Can query on one/)).toBeTruthy();
});

test('Viewers get no New, since they can’t create anything', async () => {
  api.getCurrentUser.mockResolvedValue({ user: { ...user, role: Role.VIEWER } });
  api.listFolders.mockResolvedValue({ folders: [] });
  renderApp('/browse');
  await screen.findByRole('navigation', { name: 'Main' });
  expect(screen.queryByRole('button', { name: 'New' })).toBeNull();
});

test('old Connections and Status addresses open in Settings', async () => {
  api.getCurrentUser.mockResolvedValue({ user: { ...user, role: Role.ADMIN } });
  const { router } = renderApp('/connections/new');
  await waitFor(() => expect(router.state.location.pathname).toBe('/settings/connections/new'));
  await router.navigate('/status');
  await waitFor(() => expect(router.state.location.pathname).toBe('/settings/status'));
});

test('tells someone uninvited the email they signed in with', async () => {
  window.history.replaceState(null, '', '/?sign_in_error=not_invited&email=eve%40example.com');
  renderApp();
  expect(await screen.findByText("You haven't been invited")).toBeTruthy();
  expect(screen.getByText('eve@example.com')).toBeTruthy();
});

test('tells someone uninvited to open their invitation’s link, if they have one', async () => {
  window.history.replaceState(null, '', '/?sign_in_error=not_invited&email=eve%40example.com');
  renderApp();
  expect(await screen.findByText(/If you have an invitation, open its link to join/)).toBeTruthy();
});

test('explains an invitation link that no longer works', async () => {
  window.history.replaceState(null, '', '/?sign_in_error=link_expired');
  renderApp();
  expect(await screen.findByText('That link has expired. Ask an admin for a new one.')).toBeTruthy();
  expect(await screen.findByRole('link', { name: 'Sign in with Acme SSO' })).toBeTruthy();
});
