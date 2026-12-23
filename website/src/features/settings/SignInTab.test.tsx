import { Code, ConnectError } from '@connectrpc/connect';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { Role } from '../../gen/glint/v1/session_pb';
import { renderRoutes } from '../../test-utils';
import { providerId, SignInTab } from './SignInTab';

const api = vi.hoisted(() => ({
  listIdentityProviders: vi.fn(),
  createIdentityProvider: vi.fn(),
  updateIdentityProvider: vi.fn(),
  deleteIdentityProvider: vi.fn(),
  setUpScim: vi.fn(),
  updateScim: vi.fn(),
  turnOffScim: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ identityProviderClient: api }));

const acme = {
  id: 'acme-sso',
  name: 'Acme SSO',
  issuer: 'https://acme.okta.com',
  clientId: 'glint',
  enabled: true,
  callbackUrl: 'https://glint.example.com/auth/oidc/acme-sso/callback',
  people: 3,
  onlyWayIn: 2,
  scimEnabled: false,
  scimPeople: 0,
  scimProblem: '',
  scimAddsPeople: false,
  scimRole: Role.VIEWER,
};

beforeEach(() => {
  for (const call of Object.values(api)) {
    call.mockReset().mockResolvedValue({});
  }
  api.listIdentityProviders.mockResolvedValue({ providers: [acme], callbackBase: 'https://glint.example.com/auth/oidc/' });
});

function renderTab() {
  return renderRoutes([{ path: '*', element: <SignInTab /> }], '/settings/sign-in');
}

test('a provider’s ID comes from its name', () => {
  expect(providerId('Acme SSO')).toBe('acme-sso');
  expect(providerId('  Okta (Staff) — EU ')).toBe('okta-staff-eu');
  expect(providerId('Société Générale')).toBe('societe-generale');
  expect(providerId('日本')).toBe('');
});

test('lists the providers, with who signs in with them', async () => {
  renderTab();
  const row = await screen.findByRole('row', { name: /Acme SSO/ });
  expect(within(row).getByText('https://acme.okta.com')).toBeTruthy();
  expect(within(row).getByText('On')).toBeTruthy();
  expect(within(row).getByText('3 people')).toBeTruthy();
});

test('says when there are none', async () => {
  api.listIdentityProviders.mockResolvedValue({ providers: [], callbackBase: 'https://glint.example.com/auth/oidc/' });
  renderTab();
  expect(await screen.findByText('No identity providers yet. People sign in with passkeys.')).toBeTruthy();
});

test('adding one shows its callback as the name is typed, and says why Glint refused it', async () => {
  api.createIdentityProvider.mockRejectedValueOnce(
    new ConnectError("Glint couldn't read the provider's settings", Code.InvalidArgument),
  );
  renderTab();
  fireEvent.click(await screen.findByRole('button', { name: 'Add an identity provider' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add an identity provider' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: /^Name/ }), { target: { value: 'Beta Okta' } });
  expect(within(dialog).getByLabelText('Callback').textContent).toBe('https://glint.example.com/auth/oidc/beta-okta/callback');
  fireEvent.change(within(dialog).getByRole('textbox', { name: /^Issuer/ }), { target: { value: 'https://beta.okta.com' } });
  fireEvent.change(within(dialog).getByRole('textbox', { name: /^Client ID/ }), { target: { value: 'glint' } });
  fireEvent.change(within(dialog).getByLabelText(/^Client secret/), { target: { value: 'shh' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }));

  expect(await within(dialog).findByText("Glint couldn't read the provider's settings")).toBeTruthy();
  expect(api.createIdentityProvider).toHaveBeenCalledWith({
    id: 'beta-okta',
    name: 'Beta Okta',
    issuer: 'https://beta.okta.com',
    clientId: 'glint',
    clientSecret: 'shh',
  });

  // Tried again, it's added, and the list shows it.
  api.createIdentityProvider.mockResolvedValueOnce({ provider: { ...acme, id: 'beta-okta', name: 'Beta Okta' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }));
  await waitFor(() => expect(api.listIdentityProviders).toHaveBeenCalledTimes(2));
});

test('editing keeps the secret unless a new one is typed', async () => {
  renderTab();
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Acme SSO' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit Acme SSO' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: /^Name/ }), { target: { value: 'Acme' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(api.updateIdentityProvider).toHaveBeenCalledWith({
      id: 'acme-sso',
      name: 'Acme',
      clientId: 'glint',
      clientSecret: undefined,
      enabled: true,
    }),
  );
});

test('turning one off keeps it', async () => {
  renderTab();
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Acme SSO' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Turn off' }));
  await waitFor(() =>
    expect(api.updateIdentityProvider).toHaveBeenCalledWith({ id: 'acme-sso', name: 'Acme SSO', clientId: 'glint', enabled: false }),
  );
  expect(api.deleteIdentityProvider).not.toHaveBeenCalled();
});

test('removing one says who would need a sign-in link', async () => {
  renderTab();
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Acme SSO' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Remove Acme SSO?' });
  expect(within(dialog).getByText('2 people sign in only with it')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(api.deleteIdentityProvider).toHaveBeenCalledWith({ id: 'acme-sso' }));
});

test('setting up SCIM shows its token once', async () => {
  api.setUpScim.mockResolvedValue({
    token: 'glint_scim_abc',
    scimUrl: 'https://glint.example.com/scim/v2',
    provider: { ...acme, scimEnabled: true },
  });
  renderTab();
  const row = await screen.findByRole('row', { name: /Acme SSO/ });
  expect(within(row).getAllByText('Off')).toHaveLength(1);
  fireEvent.click(within(row).getByRole('button', { name: 'Actions for Acme SSO' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Set up SCIM…' }));
  const dialog = await screen.findByRole('dialog', { name: 'SCIM for Acme SSO' });
  api.listIdentityProviders.mockResolvedValue({
    providers: [{ ...acme, scimEnabled: true }],
    callbackBase: 'https://glint.example.com/auth/oidc/',
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Make a token' }));

  expect((await within(dialog).findByLabelText('Token')).textContent).toBe('glint_scim_abc');
  expect(within(dialog).getByLabelText('SCIM address').textContent).toBe('https://glint.example.com/scim/v2');
  expect(api.setUpScim).toHaveBeenCalledWith({ id: 'acme-sso', addsPeople: false, role: Role.VIEWER });
  expect(await screen.findByText('Manages 0 people')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByText('glint_scim_abc')).toBeNull());
});

test('a provider with SCIM can have a new token, or turn it off', async () => {
  api.listIdentityProviders.mockResolvedValue({
    providers: [{ ...acme, scimEnabled: true, scimPeople: 1 }],
    callbackBase: 'https://glint.example.com/auth/oidc/',
  });
  renderTab();
  const row = await screen.findByRole('row', { name: /Acme SSO/ });
  expect(within(row).getByText('Manages 1 person')).toBeTruthy();
  fireEvent.click(within(row).getByRole('button', { name: 'Actions for Acme SSO' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Make a new SCIM token…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Make a new SCIM token for Acme SSO?' });
  expect(within(dialog).getByText(/stops working at once/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(api.setUpScim).not.toHaveBeenCalled();

  fireEvent.click(within(row).getByRole('button', { name: 'Actions for Acme SSO' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Turn off SCIM' }));
  await waitFor(() => expect(api.turnOffScim).toHaveBeenCalledWith({ id: 'acme-sso' }));
});

test('says what SCIM couldn’t do', async () => {
  api.listIdentityProviders.mockResolvedValue({
    providers: [{ ...acme, scimEnabled: true, scimProblem: 'Ada is the last active Admin, so Glint kept them active.' }],
    callbackBase: 'https://glint.example.com/auth/oidc/',
  });
  renderTab();
  expect(await screen.findByText("Acme SSO couldn't make a change through SCIM")).toBeTruthy();
  expect(screen.getByText('Ada is the last active Admin, so Glint kept them active.')).toBeTruthy();
});

test('setting up SCIM can let the provider add people, as Editors', async () => {
  api.setUpScim.mockResolvedValue({ token: 'glint_scim_abc', scimUrl: 'https://glint.example.com/scim/v2' });
  renderTab();
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Acme SSO' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Set up SCIM…' }));
  const dialog = await screen.findByRole('dialog', { name: 'SCIM for Acme SSO' });
  expect(within(dialog).queryByRole('combobox', { name: /^As/ })).toBeNull();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /Add the people it assigns Glint to/ }));
  fireEvent.click(within(dialog).getByRole('combobox', { name: /^As/ }));
  fireEvent.click(await screen.findByRole('option', { name: 'Editors' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Make a token' }));
  await waitFor(() =>
    expect(api.setUpScim).toHaveBeenCalledWith({ id: 'acme-sso', addsPeople: true, role: Role.EDITOR }),
  );
});

test('who SCIM adds can change without a new token', async () => {
  api.listIdentityProviders.mockResolvedValue({
    providers: [{ ...acme, scimEnabled: true, scimAddsPeople: true, scimRole: Role.EDITOR }],
    callbackBase: 'https://glint.example.com/auth/oidc/',
  });
  renderTab();
  const row = await screen.findByRole('row', { name: /Acme SSO/ });
  expect(within(row).getByText('Adds people as Editors')).toBeTruthy();
  fireEvent.click(within(row).getByRole('button', { name: 'Actions for Acme SSO' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Who SCIM adds…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Who Acme SSO adds through SCIM' });
  const adds = within(dialog).getByRole<HTMLInputElement>('checkbox', { name: /Add the people it assigns Glint to/ });
  expect(adds.checked).toBe(true);
  fireEvent.click(adds);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(api.updateScim).toHaveBeenCalledWith({ id: 'acme-sso', addsPeople: false, role: Role.EDITOR }),
  );
  expect(api.setUpScim).not.toHaveBeenCalled();
});
