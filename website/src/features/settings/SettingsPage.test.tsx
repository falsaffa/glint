import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { FolderAccess } from '../../gen/glint/v1/folder_pb';
import { Role } from '../../gen/glint/v1/session_pb';
import { TopLevelFolders } from '../../gen/glint/v1/settings_pb';
import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { appsSwitched } from '../session/appsSlice';
import { fetchCurrentUser } from '../session/sessionSlice';
import { SettingsPage } from './SettingsPage';

const api = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getGeneral: vi.fn(),
  updateGeneral: vi.fn(),
  getAiSettings: vi.fn(),
  updateAiSettings: vi.fn(),
  getChartColors: vi.fn(),
  updateChartColors: vi.fn(),
  getImageSettings: vi.fn(),
  listUsers: vi.fn(),
  listIdentityProviders: vi.fn(),
  updateUser: vi.fn(),
  deactivateUser: vi.fn(),
  reactivateUser: vi.fn(),
  createInvitation: vi.fn(),
  createInvitationLink: vi.fn(),
  createSignInLink: vi.fn(),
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
  listContentFolders: vi.fn(),
  listContentItems: vi.fn(),
  getContentGrants: vi.fn(),
  setContentGrants: vi.fn(),
  searchPrincipals: vi.fn(),
  listFolders: vi.fn(),
  listShared: vi.fn(() => Promise.resolve({ items: [] as object[] })),
}));
vi.mock('../../api/clients', () => ({
  identityProviderClient: api,
  sessionClient: api,
  settingsClient: api,
  connectionClient: api,
  schemaClient: api,
  chartClient: api,
  statusClient: api,
  contentClient: api,
  folderClient: api,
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
  identityIssuers: [],
  managedBy: [],
};
const ben = {
  id: 'u2',
  name: 'Ben',
  email: 'ben@example.com',
  role: Role.EDITOR,
  lastSignInAt: timestampFromMs(0),
  deactivated: false,
  groups: [{ id: 'g1', name: 'Finance' }],
  identityIssuers: [],
  managedBy: [],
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
  api.listUsers.mockResolvedValue({ users: [ada, ben], invitations: [cy], emailConfigured: true });
  api.listIdentityProviders.mockResolvedValue({ providers: [{ issuer: 'https://acme.okta.com', name: 'Acme SSO' }] });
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

test('has General, Users, Groups, Sign-in, Email, Connections, Content, Charts, AI, Audit log, and Status tabs, and opens General first', async () => {
  const { router } = await renderSettings('/settings');
  await waitFor(() => expect(router.state.location.pathname).toBe('/settings/general'));
  const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
  expect(tabs).toEqual(['General', 'Users', 'Groups', 'Sign-in', 'Email', 'Connections', 'Content', 'Charts', 'AI', 'Audit log', 'Status']);
  fireEvent.click(screen.getByRole('tab', { name: 'Status' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/settings/status'));
  expect(await screen.findByText('System status')).toBeTruthy();
});

test('AI turns AI apps off, and the account menu follows', async () => {
  api.getAiSettings.mockResolvedValue({ settings: { mcpEnabled: true } });
  const { store } = await renderSettings('/settings/ai');
  store.dispatch(appsSwitched(true));
  const toggle = await screen.findByRole<HTMLInputElement>('switch', { name: /Let AI apps use Glint/ });
  expect(toggle.checked).toBe(true);
  fireEvent.click(toggle);
  await waitFor(() => expect(api.updateAiSettings).toHaveBeenCalledWith({ settings: { mcpEnabled: false } }));
  await waitFor(() => expect(store.getState().apps.enabled).toBe(false));

  // If saving fails, the switch goes back to what's true.
  api.updateAiSettings.mockRejectedValue(new Error('offline'));
  fireEvent.click(toggle);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(toggle.checked).toBe(false);
  expect(store.getState().apps.enabled).toBe(false);
});

test('General saves who can create top-level folders', async () => {
  await renderSettings('/settings/general');
  fireEvent.click(await screen.findByRole('radio', { name: 'Admins only' }));
  await waitFor(() =>
    expect(api.updateGeneral).toHaveBeenCalledWith({ general: { topLevelFolders: TopLevelFolders.ADMINS } }),
  );
});

test('General sets how long dashboards keep results, or that they don’t', async () => {
  api.getGeneral.mockResolvedValue({ general: { topLevelFolders: TopLevelFolders.ADMINS, dashboardCacheMinutes: 15 } });
  await renderSettings('/settings/general');
  const amount = (await screen.findByRole('textbox', { name: 'How long to keep results' })) as HTMLInputElement;
  const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
  expect([amount.value, save.disabled]).toEqual(['15', true]);

  fireEvent.change(amount, { target: { value: '1441' } });
  expect(screen.getByText('Choose from 1 to 1,440')).toBeTruthy();
  expect(save.disabled).toBe(true);
  fireEvent.change(amount, { target: { value: '30' } });
  fireEvent.click(save);
  await waitFor(() =>
    expect(api.updateGeneral).toHaveBeenLastCalledWith({
      general: { topLevelFolders: TopLevelFolders.ADMINS, dashboardCacheMinutes: 30 },
    }),
  );
  await waitFor(() => expect(save.disabled).toBe(true));

  fireEvent.click(screen.getByRole('switch', { name: /Keep results for a while/ }));
  expect(screen.queryByRole('textbox', { name: 'How long to keep results' })).toBeNull();
  fireEvent.click(save);
  await waitFor(() =>
    expect(api.updateGeneral).toHaveBeenLastCalledWith({
      general: { topLevelFolders: TopLevelFolders.ADMINS, dashboardCacheMinutes: 0 },
    }),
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

test('a user’s own address points them out, whatever was searched for', async () => {
  const { router } = await renderSettings('/settings/users/u2');
  const pointedOut = () => screen.getAllByRole('row').filter((row) => row.getAttribute('aria-current') === 'true');
  expect(await screen.findByRole('table', { name: 'Users' })).toBeTruthy();
  expect(pointedOut().map((row) => within(row).queryByText('Ben') !== null)).toEqual([true]);

  // As from a notification, about someone the list doesn't have yet.
  fireEvent.change(screen.getByLabelText('Search users'), { target: { value: 'ada' } });
  expect(pointedOut()).toEqual([]);
  api.listUsers.mockResolvedValue({ users: [ada, ben, { ...ben, id: 'u9', name: 'Zoe' }], invitations: [] });
  await act(() => router.navigate('/settings/users/u9'));
  await waitFor(() => expect(pointedOut().map((row) => within(row).queryByText('Zoe') !== null)).toEqual([true]));
  expect(screen.getByLabelText<HTMLInputElement>('Search users').value).toBe('');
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
  api.listUsers.mockResolvedValue({ users: [ada], invitations: [], emailConfigured: false });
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
  api.listUsers.mockResolvedValue({ users: [ada], invitations: [cy], emailConfigured: false });
  await renderSettings('/settings/users');
  expect((await screen.findByRole('link', { name: 'set up email' })).getAttribute('href')).toBe('/settings/email');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for the invitation to Cy' }));
  const resend = await screen.findByRole('menuitem', { name: 'Resend' });
  expect(resend.hasAttribute('disabled') || resend.getAttribute('data-disabled') === 'true').toBe(true);
});

test('inviting needs nothing set up beyond Glint', async () => {
  api.listUsers.mockResolvedValue({ users: [ada], invitations: [], emailConfigured: true });
  await renderSettings('/settings/users');
  expect((await screen.findByRole<HTMLButtonElement>('button', { name: 'Invite' })).disabled).toBe(false);
  expect(screen.queryByText("Inviting isn't set up")).toBeNull();
});

test('Users shows who an identity provider manages', async () => {
  api.listUsers.mockResolvedValue({ users: [ada, { ...ben, managedBy: ['Acme SSO'] }], invitations: [], emailConfigured: true });
  await renderSettings('/settings/users');
  const row = await screen.findByRole('row', { name: /Ben/ });
  expect(within(row).getByText('Managed by Acme SSO')).toBeTruthy();
  expect(within(screen.getByRole('row', { name: /Ada/ })).queryByText(/Managed by/)).toBeNull();
});

test('Users shows how each person signs in, and makes a sign-in link', async () => {
  api.listUsers.mockResolvedValue({
    users: [
      { ...ada, passkeys: 2, identities: 0 },
      { ...ben, passkeys: 0, identities: 2, identityIssuers: ['https://acme.okta.com', 'https://removed.example.com'] },
    ],
    invitations: [],
    emailConfigured: true,
  });
  api.createSignInLink.mockResolvedValue({ link: 'https://glint.example.com/sign-in-link/abc', emailed: true });
  await renderSettings('/settings/users');
  const users = await screen.findByRole('table', { name: 'Users' });
  expect(within(users).getByText('2 passkeys')).toBeTruthy();
  // Each identity is named for its provider, on or off. One that's gone is just an identity provider.
  expect(within(users).getByText('Acme SSO · Identity provider')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Actions for Ben' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Make a sign-in link…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Sign-in link for Ben' });
  expect(within(dialog).getByText(/emails it to ben@example.com, and says that you made it/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Make the link' }));
  await waitFor(() => expect(api.createSignInLink).toHaveBeenCalledWith({ userId: 'u2' }));
  expect(await within(dialog).findByDisplayValue('https://glint.example.com/sign-in-link/abc')).toBeTruthy();
  expect(within(dialog).getByText(/emailed it to ben@example.com/)).toBeTruthy();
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

test('Content lists every folder, says it’s viewed as an admin, and opens one read-only', async () => {
  api.listContentFolders.mockResolvedValue({
    folders: [
      { id: 'f1', name: 'Finance', parentId: '', myFolder: false, ownerName: '', access: FolderAccess.ADMIN, grantCount: 2 },
      { id: 'f2', name: 'Payroll', parentId: 'f1', myFolder: false, ownerName: '', access: FolderAccess.ADMIN, grantCount: 0 },
      { id: 'f3', name: 'Archive', parentId: '', myFolder: false, ownerName: '', access: 0, grantCount: 0 },
      { id: 'm1', name: 'My Folder', parentId: '', myFolder: true, ownerName: 'Ben', access: 0, grantCount: 0 },
      { id: 'm2', name: 'Plans', parentId: 'm1', myFolder: false, ownerName: 'Ben', access: 0, grantCount: 1 },
    ],
  });
  api.listContentItems.mockResolvedValue({
    charts: [{ id: 'c1', folderId: 'm2', name: 'Ideas', updatedBy: 'Ben' }],
    dashboards: [],
    documents: [],
  });
  await renderSettings('/settings/content');
  expect(await screen.findByText('You’re viewing all content as an admin')).toBeTruthy();

  const organization = await screen.findByRole('table', { name: 'Organization folders' });
  const names = within(organization)
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.querySelector('td')?.textContent);
  expect(names).toEqual(['Archive', 'Finance', 'Payroll']);
  // Archive grants nobody, and Ada has no access to it, so it's not a link to Browse.
  const archive = within(organization).getByText('Archive').closest('tr')!;
  expect(within(archive).getByText('Nobody')).toBeTruthy();
  expect(within(archive).getByText('No access')).toBeTruthy();
  expect(within(archive).queryByRole('link')).toBeNull();
  expect(within(organization).getByRole('link', { name: 'Finance' }).getAttribute('href')).toBe('/browse/f1');

  const personal = screen.getByRole('table', { name: 'My Folders' });
  expect(within(personal).getByText('Ben’s Folder')).toBeTruthy();
  fireEvent.click(within(personal).getByRole('button', { name: 'Open Plans' }));
  const dialog = await screen.findByRole('dialog', { name: 'Inside Plans' });
  expect(await within(dialog).findByText('Ideas')).toBeTruthy();
  expect(api.listContentItems).toHaveBeenCalledWith({ folderId: 'm2' });
});

test('Content lets an admin give themselves access to any folder', async () => {
  api.listContentFolders.mockResolvedValue({
    folders: [{ id: 'f3', name: 'Archive', parentId: '', myFolder: false, ownerName: '', access: 0, grantCount: 0 }],
  });
  api.getContentGrants.mockResolvedValue({ grants: [], inherited: [], myFolder: false });
  const me = { who: { case: 'userId', value: 'u1' }, name: 'Ada', email: 'ada@example.com', role: Role.ADMIN, everyone: false };
  api.searchPrincipals.mockResolvedValue({ principals: [me] });
  api.listFolders.mockResolvedValue({ folders: [], canCreateTopLevel: true });
  await renderSettings('/settings/content');
  fireEvent.click(await screen.findByRole('button', { name: 'Access to Archive' }));
  const dialog = await screen.findByRole('dialog', { name: 'Share Archive' });
  expect(await within(dialog).findByText(/You’re changing this as an admin/)).toBeTruthy();
  expect(api.getContentGrants).toHaveBeenCalledWith({ folderId: 'f3' });
  const search = within(dialog).getByRole('combobox', { name: 'Add people or groups' });
  // Mantine takes a change to an input without focus for autofill, not typing.
  search.focus();
  fireEvent.change(search, { target: { value: 'ada' } });
  fireEvent.click(await screen.findByRole('option', { name: /^Ada/ }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.setContentGrants).toHaveBeenCalled());
  const { folderId, grants } = api.setContentGrants.mock.calls[0]![0];
  expect(folderId).toBe('f3');
  expect(grants.map((g: { principal: { who: object }; level: FolderAccess }) => [g.principal.who, g.level])).toEqual([
    [{ case: 'userId', value: 'u1' }, FolderAccess.VIEWER],
  ]);
  // The list reloads, and Browse learns of the new access.
  await waitFor(() => expect(api.listContentFolders).toHaveBeenCalledTimes(2));
  expect(api.listFolders).toHaveBeenCalled();
});
