import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { renderRoutes } from '../../test-utils';
import { reachableFromCloud } from './appSetup';
import { UserMenu } from './UserMenu';

const api = vi.hoisted(() => ({ getAppSetup: vi.fn() }));
vi.mock('../../api/clients', () => ({ appClient: api, sessionClient: api }));

beforeEach(() => {
  api.getAppSetup.mockReset().mockResolvedValue({
    mcpUrl: 'http://localhost:1230/mcp',
    clientId: 'glint-mcp',
    enabled: true,
  });
});

async function open() {
  renderRoutes(
    [
      {
        path: '*',
        element: <UserMenu user={{ id: '1', name: 'Tess Ting', email: '', role: 'editor' }} />,
      },
    ],
    '/',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Tess Ting' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Connect AI apps (MCP)' }));
  await screen.findByRole('dialog', { name: 'Connect AI apps (MCP)' });
}

test('the commands ask only for reading until making changes is chosen', async () => {
  await open();
  expect(await screen.findByText(/"scopes":"read"/)).toBeTruthy();
  expect(screen.getByText(/untick it/)).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Read and make changes' }));
  expect(screen.getByText(/^claude mcp add-json/).textContent).toBe(
    `claude mcp add-json glint '{"type":"http","url":"http://localhost:1230/mcp","oauth":{"clientId":"glint-mcp","scopes":"read change"}}'\nclaude mcp login glint`,
  );
  expect(screen.getByText(/Leave “Make changes” ticked/)).toBeTruthy();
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
