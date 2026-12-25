import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { renderRoutes } from '../../test-utils';
import { AccountPage } from './AccountPage';

const api = vi.hoisted(() => ({
  listWaysIn: vi.fn(),
  renamePasskey: vi.fn(),
  removePasskey: vi.fn(),
  unlinkIdentity: vi.fn(),
  listSignInProviders: vi.fn(),
  startLinkingProvider: vi.fn(),
  createPasskey: vi.fn(),
  listConnectedApps: vi.fn(),
  disconnectApp: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ accountClient: api, appClient: api }));
vi.mock('../../api/signIn', async (original) => ({
  ...(await original<typeof import('../../api/signIn')>()),
  listSignInProviders: api.listSignInProviders,
  startLinkingProvider: api.startLinkingProvider,
}));
vi.mock('../../api/passkeys', async (original) => ({
  ...(await original<typeof import('../../api/passkeys')>()),
  createPasskey: api.createPasskey,
}));

const laptop = { id: 'p1', name: 'Passkey 1', createdAt: timestampFromMs(0) };

beforeEach(() => {
  for (const call of Object.values(api)) {
    call.mockReset().mockResolvedValue({});
  }
  api.listWaysIn.mockResolvedValue({ passkeys: [laptop], identities: [] });
  api.listSignInProviders.mockResolvedValue([{ name: 'acme', label: 'Acme SSO', issuer: 'https://id.example.com' }]);
  api.createPasskey.mockResolvedValue(undefined);
  api.listConnectedApps.mockResolvedValue({ apps: [] });
});

function renderAccount(path = '/account') {
  return renderRoutes([{ path: '/account', element: <AccountPage /> }], path);
}

test('lists passkeys, and adds one', async () => {
  renderAccount();
  const table = await screen.findByRole('table', { name: 'Passkeys' });
  expect(within(table).getByText('Passkey 1')).toBeTruthy();
  expect(within(table).getByText('Never')).toBeTruthy();
  api.listWaysIn.mockResolvedValue({ passkeys: [laptop, { ...laptop, id: 'p2', name: 'Passkey 2' }], identities: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' }));
  await waitFor(() => expect(api.createPasskey).toHaveBeenCalledWith({ purpose: 'add' }));
  expect(await screen.findByText('Passkey 2')).toBeTruthy();
});

test('renames a passkey', async () => {
  renderAccount();
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Passkey 1' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Rename passkey' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: /Name/ }), { target: { value: 'Laptop' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.renamePasskey).toHaveBeenCalledWith({ id: 'p1', name: 'Laptop' }));
});

test('says why the last way in can’t be removed', async () => {
  api.removePasskey.mockRejectedValue(
    new ConnectError("It's your only way to sign in. Add another one first.", Code.FailedPrecondition),
  );
  renderAccount();
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Passkey 1' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Remove Passkey 1?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(api.removePasskey).toHaveBeenCalledWith({ id: 'p1' }));
  expect(await screen.findByText(/your only way to sign in/)).toBeTruthy();
});

test('links the provider by asking Glint where to go', async () => {
  const assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, assign });
  api.startLinkingProvider.mockResolvedValue('https://id.example.com/authorize?state=s');
  renderAccount();
  fireEvent.click(await screen.findByRole('button', { name: 'Link your Acme SSO account' }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith('https://id.example.com/authorize?state=s'));
  expect(api.startLinkingProvider).toHaveBeenCalledWith(expect.objectContaining({ name: 'acme' }));
  // Nothing is a plain link, which any other site could send someone to.
  expect(screen.queryByRole('link', { name: 'Link your Acme SSO account' })).toBeNull();
  vi.unstubAllGlobals();
});

test('says why linking couldn’t start', async () => {
  const { LinkError } = await import('../../api/signIn');
  api.startLinkingProvider.mockRejectedValue(new LinkError('unavailable'));
  renderAccount();
  fireEvent.click(await screen.findByRole('button', { name: 'Link your Acme SSO account' }));
  expect(await screen.findByText("Glint couldn't reach Acme SSO. Try again in a moment.")).toBeTruthy();
});

test('explains a link that another account started', async () => {
  renderAccount('/account?link_error=another_account');
  expect(await screen.findByText(/started from another Glint account/)).toBeTruthy();
});

test('says the provider is linked, and unlinks it', async () => {
  api.listWaysIn.mockResolvedValue({
    passkeys: [laptop],
    identities: [{ id: 'i1', issuer: 'https://id.example.com', email: 'ada@example.com', createdAt: timestampFromMs(0) }],
  });
  renderAccount('/account?linked=1');
  expect(await screen.findByText('Your account is linked')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Unlink…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Unlink your Acme SSO account?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Unlink' }));
  await waitFor(() => expect(api.unlinkIdentity).toHaveBeenCalledWith({ id: 'i1' }));
});

test('explains an account that is someone else’s', async () => {
  renderAccount('/account?link_error=identity_taken');
  expect(await screen.findByText(/someone else's way into Glint/)).toBeTruthy();
});

test('lists connected apps, and disconnects one at once', async () => {
  const claude = { id: 'g1', name: 'Claude', clientId: 'https://claude.ai/oauth/x', canChange: true, connectedAt: timestampFromMs(0) };
  api.listConnectedApps.mockResolvedValue({ apps: [claude] });
  renderAccount();
  const table = await screen.findByRole('table', { name: 'Connected apps' });
  expect(within(table).getByText('Claude')).toBeTruthy();
  expect(within(table).getByText('Read and make changes')).toBeTruthy();
  api.listConnectedApps.mockResolvedValue({ apps: [] });
  fireEvent.click(within(table).getByRole('button', { name: 'Disconnect…' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
  await waitFor(() => expect(api.disconnectApp).toHaveBeenCalledWith({ id: 'g1' }));
  expect(await screen.findByText(/No AI apps yet/)).toBeTruthy();
});
