import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { Role } from '../../gen/glint/v1/session_pb';
import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { reachableFromCloud } from './appSetup';
import { fetchCurrentUser } from './sessionSlice';
import { UserMenu } from './UserMenu';

const api = vi.hoisted(() => ({ getCurrentUser: vi.fn(), getAppSetup: vi.fn(), listConnectedApps: vi.fn(), disconnectApp: vi.fn() }));
vi.mock('../../api/clients', () => ({ appClient: api, sessionClient: api }));

beforeEach(() => {
  api.getAppSetup.mockReset().mockResolvedValue({
    mcpUrl: 'http://localhost:1230/mcp',
    clientId: 'glint-mcp',
    enabled: true,
  });
  api.listConnectedApps.mockReset().mockResolvedValue({ apps: [] });
  api.disconnectApp.mockReset().mockResolvedValue({});
});

async function open(role = Role.EDITOR) {
  const store = createStore();
  api.getCurrentUser.mockResolvedValue({ user: { id: '1', name: 'Tess Ting', email: '', role } });
  await store.dispatch(fetchCurrentUser());
  renderRoutes(
    [
      {
        path: '*',
        element: <UserMenu user={{ id: '1', name: 'Tess Ting', email: '', role: 'editor' }} />,
      },
    ],
    '/',
    store,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Tess Ting' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Connect AI apps (MCP)' }));
  await screen.findByRole('dialog', { name: 'Connect AI apps (MCP)' });
}

test('the commands ask for what’s ticked, which is to read and remember at first', async () => {
  await open();
  expect(await screen.findByText(/"scopes":"read remember"/)).toBeTruthy();
  expect(screen.getByText(/Leave “Remember what you tell it” ticked. If it lists “Make changes”, untick it/)).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Remember what you tell it' }));
  expect(screen.getByText(/"scopes":"read"/)).toBeTruthy();
  expect(screen.getByText(/If it lists “Remember what you tell it” or “Make changes”, untick it/)).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Make changes' }));
  expect(screen.getByText(/^claude mcp add-json/).textContent).toBe(
    `claude mcp add-json glint '{"type":"http","url":"http://localhost:1230/mcp","oauth":{"clientId":"glint-mcp","scopes":"read change"}}'\nclaude mcp login glint`,
  );
  expect(screen.getByText(/Leave “Make changes” ticked/)).toBeTruthy();
});

test('only admins can ask for an app to review context, which starts unticked', async () => {
  await open();
  await screen.findByText(/"scopes":"read remember"/);
  expect(screen.queryByRole('checkbox', { name: /Review context/ })).toBeNull();
  cleanup();

  await open(Role.ADMIN);
  await screen.findByText(/"scopes":"read remember"/);
  expect(screen.queryByText(/Tick “Review context for everyone”/)).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Review context for everyone' }));
  expect(screen.getByText(/"scopes":"read remember review"/)).toBeTruthy();
  expect(screen.getByText(/Tick “Review context for everyone”\./)).toBeTruthy();
});

test('lists the connected apps with what each can’t do, and disconnects one', async () => {
  const local = { id: 'g1', name: 'Claude Code', clientId: 'glint-mcp', canChange: false, canRemember: false, connectedAt: timestampFromMs(0) };
  const claude = { ...local, id: 'g2', name: 'Claude', clientId: 'https://claude.ai/oauth/x', canChange: true, canRemember: true, canReview: true };
  api.listConnectedApps.mockResolvedValue({ apps: [local, claude] });
  await open();
  expect(await screen.findByRole('heading', { name: 'Connected apps 2' })).toBeTruthy();
  const [first, second] = within(screen.getByRole('table', { name: 'Connected apps' })).getAllByRole('row');
  expect(first!.textContent).toContain('Claude Code On a computer');
  expect(within(first!).getByText('Can’t remember')).toBeTruthy();
  expect(within(first!).getByText('Can’t make changes')).toBeTruthy();
  expect(second!.textContent).toContain('claude.ai');
  expect(within(second!).getByText('Read, make changes, remember, and review context')).toBeTruthy();
  expect(within(second!).queryByText(/^Can’t/)).toBeNull();
  expect(screen.getByText(/disconnect it, then connect it again with the steps below/)).toBeTruthy();

  api.listConnectedApps.mockResolvedValue({ apps: [claude] });
  fireEvent.click(within(first!).getByRole('button', { name: 'Disconnect…' }));
  const confirm = within(await screen.findByRole('dialog', { name: 'Disconnect Claude Code?' }));
  fireEvent.click(confirm.getByRole('button', { name: 'Disconnect' }));
  expect(await screen.findByRole('heading', { name: 'Connected apps 1' })).toBeTruthy();
  expect(api.disconnectApp).toHaveBeenCalledWith({ id: 'g1' });
  // Nothing is missing any more, so nothing says how to add it.
  expect(screen.queryByText(/disconnect it, then connect it again/)).toBeNull();
  expect(screen.getByRole('dialog', { name: 'Connect AI apps (MCP)' })).toBeTruthy();
});

test('every way to connect uses the address Glint is deployed at', async () => {
  const mcpUrl = 'https://glint.example.com/mcp';
  api.getAppSetup.mockResolvedValue({ mcpUrl, clientId: 'glint-mcp', enabled: true });
  await open();
  const dialog = screen.getByRole('dialog', { name: 'Connect AI apps (MCP)' });
  for (const name of ['Claude Code', 'Cursor', 'Claude and ChatGPT', 'Other']) {
    fireEvent.click(await screen.findByRole('tab', { name }));
    await waitFor(() => expect(screen.getByRole('tabpanel', { name }).textContent).toContain(mcpUrl));
    expect(dialog.textContent).not.toContain('localhost');
  }
});

test('says when apps in the cloud can’t reach Glint', async () => {
  await open();
  fireEvent.click(await screen.findByRole('tab', { name: 'Claude and ChatGPT' }));
  expect(screen.getByText('These apps can’t reach this Glint')).toBeTruthy();
  expect(reachableFromCloud('https://mcp.glint.example/mcp')).toBe(true);
  expect(reachableFromCloud('http://mcp.glint.example/mcp')).toBe(false);
  expect(reachableFromCloud('https://localhost:1230/mcp')).toBe(false);
});

test('the menu doesn’t offer AI apps while an admin has them off', async () => {
  api.getAppSetup.mockResolvedValue({ mcpUrl: '', clientId: '', enabled: false });
  renderRoutes(
    [{ path: '*', element: <UserMenu user={{ id: '1', name: 'Tess Ting', email: '', role: 'admin' }} /> }],
    '/',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Tess Ting' }));
  await screen.findByRole('menuitem', { name: 'Sign out' });
  await waitFor(() => expect(api.getAppSetup).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('menuitem', { name: 'Connect AI apps (MCP)' })).toBeNull();
});

test('shows why the steps couldn’t be loaded', async () => {
  const setup = { mcpUrl: '', clientId: '', enabled: true };
  // Once for the page, and once for opening the menu.
  api.getAppSetup.mockResolvedValueOnce(setup).mockResolvedValueOnce(setup).mockRejectedValue(new Error('offline'));
  await open();
  expect(await screen.findByRole('alert')).toBeTruthy();
});

test('the icon copies the text, and says so', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  await open();
  fireEvent.click(await screen.findByRole('tab', { name: 'Other' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Copy' })[0]!);
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith('http://localhost:1230/mcp');
  vi.unstubAllGlobals();
});
