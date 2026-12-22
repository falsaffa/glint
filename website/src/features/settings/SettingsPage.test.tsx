import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { Role } from '../../gen/glint/v1/session_pb';
import { TopLevelFolders } from '../../gen/glint/v1/settings_pb';
import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { fetchCurrentUser } from '../session/sessionSlice';
import { SettingsPage } from './SettingsPage';

const api = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getGeneral: vi.fn(),
  updateGeneral: vi.fn(),
  listUsers: vi.fn(),
  updateUser: vi.fn(),
  deactivateUser: vi.fn(),
  reactivateUser: vi.fn(),
  createInvitation: vi.fn(),
  createInvitationLink: vi.fn(),
  resendInvitation: vi.fn(),
  revokeInvitation: vi.fn(),
  updateInvitation: vi.fn(),
  setUserGroups: vi.fn(),
  listGroups: vi.fn(),
  getGroup: vi.fn(),
  createGroup: vi.fn(),
  renameGroup: vi.fn(),
  deleteGroup: vi.fn(),
  addGroupMembers: vi.fn(),
  removeGroupMember: vi.fn(),
  listConnections: vi.fn(),
  getStatus: vi.fn(),
}));
vi.mock('../../api/clients', () => ({
  sessionClient: api,
  settingsClient: api,
  connectionClient: api,
  schemaClient: api,
  chartClient: api,
  statusClient: api,
}));

const day = 24 * 60 * 60 * 1000;
const everyone = { id: 'g0', name: 'Everyone', everyone: true, memberCount: 2 };
const finance = { id: 'g1', name: 'Finance', everyone: false, memberCount: 1 };
const ada = {
  id: 'u1',
  name: 'Ada',
  email: 'ada@example.com',
  role: Role.ADMIN,
  lastSignInAt: timestampFromMs(0),
  deactivated: false,
  groups: [],
};
const ben = {
  id: 'u2',
  name: 'Ben',
  email: 'ben@example.com',
  role: Role.EDITOR,
  lastSignInAt: timestampFromMs(0),
  deactivated: false,
  groups: [{ id: 'g1', name: 'Finance' }],
};
const cy = {
  id: 'i1',
  name: 'Cy',
  email: 'cy@example.com',
  role: Role.VIEWER,
  createdAt: timestampFromMs(Date.now()),
  expiresAt: timestampFromMs(Date.now() + 7 * day),
  invitedBy: 'Ada',
  groups: [],
};

beforeEach(() => {
  for (const call of Object.values(api)) {
    call.mockReset().mockResolvedValue({});
  }
  api.getCurrentUser.mockResolvedValue({ user: { id: 'u1', name: 'Ada', email: 'ada@example.com', role: Role.ADMIN } });
  api.getGeneral.mockResolvedValue({ general: { topLevelFolders: TopLevelFolders.EDITORS } });
  api.listUsers.mockResolvedValue({ users: [ada, ben], invitations: [cy], emailConfigured: true, invitationsConfigured: true });
  api.listConnections.mockResolvedValue({ connections: [] });
  api.listGroups.mockResolvedValue({ groups: [everyone, finance] });
  api.getGroup.mockImplementation(({ id }: { id: string }) =>
    Promise.resolve(id === 'g0' ? { group: everyone, members: [ada, ben] } : { group: finance, members: [ben] }),
  );
  api.getStatus.mockResolvedValue({ databaseOk: true, queueOk: true });
});

async function renderSettings(path: string) {
  const store = createStore();
  await store.dispatch(fetchCurrentUser());
  return renderRoutes([{ path: '/settings/*', element: <SettingsPage /> }], path, store);
}

test('is only for admins', async () => {
  api.getCurrentUser.mockResolvedValue({ user: { id: 'u2', name: 'Ben', email: 'ben@example.com', role: Role.EDITOR } });
  await renderSettings('/settings/users');
  expect(await screen.findByText('Settings are for admins')).toBeTruthy();
  expect(api.listUsers).not.toHaveBeenCalled();
});

test('has General, Users, Groups, Connections, and Status tabs, and opens General first', async () => {
  const { router } = await renderSettings('/settings');
  await waitFor(() => expect(router.state.location.pathname).toBe('/settings/general'));
  const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
  expect(tabs).toEqual(['General', 'Users', 'Groups', 'Connections', 'Status']);
  fireEvent.click(screen.getByRole('tab', { name: 'Status' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/settings/status'));
  expect(await screen.findByText('System status')).toBeTruthy();
});

test('General saves who can create top-level folders', async () => {
  await renderSettings('/settings/general');
  fireEvent.click(await screen.findByRole('radio', { name: 'Admins only' }));
  await waitFor(() =>
    expect(api.updateGeneral).toHaveBeenCalledWith({ general: { topLevelFolders: TopLevelFolders.ADMINS } }),
  );
});

test('Users lists users and invitations, and searches them', async () => {
  await renderSettings('/settings/users');
  const users = await screen.findByRole('table', { name: 'Users' });
  expect(within(users).getByText('Ada')).toBeTruthy();
  expect(within(users).getByText('You')).toBeTruthy();
  const invitations = screen.getByRole('table', { name: 'Invitations' });
  expect(within(invitations).getByText('cy@example.com')).toBeTruthy();
  expect(within(invitations).getByText('Invited by Ada')).toBeTruthy();

  fireEvent.change(screen.getByRole('textbox', { name: 'Search users' }), { target: { value: 'BEN' } });
  expect(within(users).queryByText('Ada')).toBeNull();
  expect(within(users).getByText('Ben')).toBeTruthy();
  expect(within(invitations).getByText('No invitations match.')).toBeTruthy();
});

test("changing a role says why it can't be done", async () => {
  api.updateUser.mockRejectedValue(
    new ConnectError('Glint needs at least one Admin. Make someone else an Admin first.', Code.FailedPrecondition),
  );
  await renderSettings('/settings/users');
  fireEvent.click(await screen.findByRole('combobox', { name: 'Role of Ada' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Viewer' }));
  await waitFor(() => expect(api.updateUser).toHaveBeenCalledWith({ id: 'u1', role: Role.VIEWER }));
  expect(await screen.findByText(/needs at least one Admin/)).toBeTruthy();
});

test('deactivating asks first', async () => {
  await renderSettings('/settings/users');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Ben' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Deactivate…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Deactivate Ben?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Deactivate' }));
  await waitFor(() => expect(api.deactivateUser).toHaveBeenCalledWith({ id: 'u2' }));
});

test('inviting without email shows the link to send', async () => {
  api.listUsers.mockResolvedValue({ users: [ada], invitations: [], emailConfigured: false, invitationsConfigured: true });
  api.createInvitation.mockResolvedValue({ invitation: cy, link: 'https://glint.example.com/invite/abc', emailed: false });
  await renderSettings('/settings/users');
  expect(await screen.findByText("Email isn't set up")).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
  const dialog = await screen.findByRole('dialog', { name: 'Invite someone' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'Cy' } });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Email' }), { target: { value: 'cy@example.com' } });
  fireEvent.click(within(dialog).getByRole('combobox', { name: /^Role/ }));
  fireEvent.click(await screen.findByRole('option', { name: 'Viewer' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Invite' }));
  await waitFor(() =>
    expect(api.createInvitation).toHaveBeenCalledWith({
      name: 'Cy',
      email: 'cy@example.com',
      role: Role.VIEWER,
      groupIds: [],
    }),
  );
  const link = await screen.findByRole('textbox', { name: 'Invitation link' });
  expect((link as HTMLInputElement).value).toBe('https://glint.example.com/invite/abc');
});

test('copying a link warns that the old one stops working', async () => {
  api.createInvitationLink.mockResolvedValue({ invitation: cy, link: 'https://glint.example.com/invite/new' });
  await renderSettings('/settings/users');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for the invitation to Cy' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy link…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Link for Cy' });
  expect(within(dialog).getByText(/Links sent before will stop working/)).toBeTruthy();
  expect(api.createInvitationLink).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Make a new link' }));
  const link = await within(dialog).findByRole('textbox', { name: 'Invitation link' });
  expect((link as HTMLInputElement).value).toBe('https://glint.example.com/invite/new');
  expect(api.createInvitationLink).toHaveBeenCalledWith({ id: 'i1' });
});

test('without email, Resend is unavailable', async () => {
  api.listUsers.mockResolvedValue({ users: [ada], invitations: [cy], emailConfigured: false, invitationsConfigured: true });
  await renderSettings('/settings/users');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for the invitation to Cy' }));
  const resend = await screen.findByRole('menuitem', { name: 'Resend' });
  expect(resend.hasAttribute('disabled') || resend.getAttribute('data-disabled') === 'true').toBe(true);
});

test('without the PocketID API key, nobody can be invited', async () => {
  api.listUsers.mockResolvedValue({ users: [ada], invitations: [], emailConfigured: true, invitationsConfigured: false });
  await renderSettings('/settings/users');
  expect(await screen.findByText("Inviting isn't set up")).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Invite' }) as HTMLButtonElement).disabled).toBe(true);
});

test('Users shows and changes the groups people are in', async () => {
  await renderSettings('/settings/users');
  const users = await screen.findByRole('table', { name: 'Users' });
  const benRow = within(users).getByText('Ben').closest('tr')!;
  expect(within(benRow).getByText('Finance')).toBeTruthy();
  fireEvent.click(within(benRow).getByRole('button', { name: 'Actions for Ben' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Change groups…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Groups for Ben' });
  // Everyone isn't offered, since everyone is in it.
  fireEvent.click(within(dialog).getByRole('combobox', { name: /^Groups/ }));
  expect(screen.queryByRole('option', { name: 'Everyone' })).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.setUserGroups).toHaveBeenCalledWith({ userId: 'u2', groupIds: ['g1'] }));
});

test('changing an invitation’s role keeps its groups', async () => {
  api.listUsers.mockResolvedValue({
    users: [ada],
    invitations: [{ ...cy, groups: [{ id: 'g1', name: 'Finance' }] }],
    emailConfigured: true,
    invitationsConfigured: true,
  });
  await renderSettings('/settings/users');
  fireEvent.click(await screen.findByRole('combobox', { name: 'Role for Cy' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Editor' }));
  await waitFor(() =>
    expect(api.updateInvitation).toHaveBeenCalledWith({ id: 'i1', role: Role.EDITOR, groupIds: ['g1'] }),
  );
});

test('Groups lists groups, and makes a new one', async () => {
  api.createGroup.mockResolvedValue({ group: { id: 'g2', name: 'Sales', everyone: false, memberCount: 0 } });
  const { router } = await renderSettings('/settings/groups');
  const table = await screen.findByRole('table', { name: 'Groups' });
  expect(within(table).getByText('Built in: every user is in it')).toBeTruthy();
  expect(within(table).getByText('1 member')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'New group' }));
  const dialog = await screen.findByRole('dialog', { name: 'New group' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'Sales' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create group' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/settings/groups/g2'));
  expect(api.createGroup).toHaveBeenCalledWith({ name: 'Sales' });
});

test('a group lists its members, who can be removed', async () => {
  await renderSettings('/settings/groups/g1');
  const members = await screen.findByRole('table', { name: 'Members' });
  expect(within(members).getByText('ben@example.com')).toBeTruthy();
  fireEvent.click(within(members).getByRole('button', { name: 'Remove Ben' }));
  await waitFor(() => expect(api.removeGroupMember).toHaveBeenCalledWith({ groupId: 'g1', userId: 'u2' }));
});

test('Everyone can’t be changed', async () => {
  await renderSettings('/settings/groups/g0');
  expect(await screen.findByText(/Every user is in Everyone/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Actions for Everyone' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
});
