import { Code, ConnectError } from '@connectrpc/connect';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { App } from '../../App';
import { renderRoutes } from '../../test-utils';

const api = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getChartColors: vi.fn(),
  listSignInProviders: vi.fn(),
  isSetUp: vi.fn(),
  describeLink: vi.fn(),
  describeInvitation: vi.fn(),
  createPasskey: vi.fn(),
  signInWithPasskey: vi.fn(),
  assign: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ sessionClient: api, chartClient: api }));
vi.mock('../../api/signIn', async (original) => ({
  ...(await original<typeof import('../../api/signIn')>()),
  listSignInProviders: api.listSignInProviders,
  isSetUp: api.isSetUp,
}));
vi.mock('../../api/passkeys', async (original) => ({
  ...(await original<typeof import('../../api/passkeys')>()),
  describeLink: api.describeLink,
  describeInvitation: api.describeInvitation,
  createPasskey: api.createPasskey,
  signInWithPasskey: api.signInWithPasskey,
}));

const { PasskeyError } = await import('../../api/passkeys');
const { takeReturnPath } = await import('./SignInPage');

beforeEach(() => {
  for (const call of Object.values(api)) {
    call.mockReset();
  }
  api.getCurrentUser.mockRejectedValue(new ConnectError('', Code.Unauthenticated));
  api.getChartColors.mockResolvedValue({});
  api.listSignInProviders.mockResolvedValue([{ name: 'acme', label: 'Acme SSO', issuer: 'https://id.example.com' }]);
  api.isSetUp.mockResolvedValue(true);
  api.createPasskey.mockResolvedValue(undefined);
  api.signInWithPasskey.mockResolvedValue(undefined);
  vi.stubGlobal('location', { ...window.location, assign: api.assign, search: '' });
});

function renderApp(path: string) {
  return renderRoutes([{ path: '*', element: <App /> }], path);
}

test('signs in with a passkey, and opens Glint', async () => {
  renderApp('/');
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
  await waitFor(() => expect(api.assign).toHaveBeenCalledWith('/'));
  expect(api.signInWithPasskey).toHaveBeenCalledOnce();
});

test('explains a passkey Glint doesn’t know', async () => {
  api.signInWithPasskey.mockRejectedValue(new PasskeyError('unknown_passkey'));
  renderApp('/');
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
  expect(await screen.findByText(/Glint doesn't know that passkey/)).toBeTruthy();
  expect(api.assign).not.toHaveBeenCalled();
});

test('a new Glint says how to set it up, and offers no sign-in', async () => {
  api.isSetUp.mockResolvedValue(false);
  renderApp('/');
  expect(await screen.findByRole('heading', { name: "Glint isn't set up yet" })).toBeTruthy();
  expect(screen.getByText('glint setup-link')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).toBeNull();
});

test('the setup link makes the first admin with a passkey, or with the provider', async () => {
  api.describeLink.mockResolvedValue({ purpose: 'setup', name: '', email: '' });
  renderApp('/setup/the-token');
  fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: 'Ada' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), { target: { value: 'ada@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create a passkey' }));
  await waitFor(() =>
    expect(api.createPasskey).toHaveBeenCalledWith({ purpose: 'setup', token: 'the-token', name: 'Ada', email: 'ada@example.com' }),
  );
  await waitFor(() => expect(api.assign).toHaveBeenCalledWith('/'));
  expect(screen.getByRole('link', { name: 'Continue with Acme SSO' }).getAttribute('href')).toBe(
    '/auth/oidc/acme/login?setup=the-token',
  );
  // It never asks who's signed in.
  expect(api.getCurrentUser).not.toHaveBeenCalled();
});

test('a used setup link says Glint is set up', async () => {
  api.describeLink.mockRejectedValue(new PasskeyError('set_up'));
  renderApp('/setup/old');
  expect(await screen.findByText(/Glint is set up already/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Create a passkey' })).toBeNull();
});

test('a sign-in link adds a passkey, or links the provider', async () => {
  api.describeLink.mockResolvedValue({ purpose: 'sign_in', name: 'Ben', email: 'ben@example.com' });
  renderApp('/sign-in-link/abc');
  expect(await screen.findByText(/Hi Ben/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Continue with Acme SSO' }).getAttribute('href')).toBe(
    '/auth/oidc/acme/login?link=abc',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create a passkey' }));
  await waitFor(() => expect(api.createPasskey).toHaveBeenCalledWith({ purpose: 'link', token: 'abc' }));
  await waitFor(() => expect(api.assign).toHaveBeenCalledWith('/'));
});

test('an expired sign-in link says so', async () => {
  api.describeLink.mockRejectedValue(new PasskeyError('link_expired'));
  renderApp('/sign-in-link/abc');
  expect(await screen.findByText("This sign-in link doesn't work")).toBeTruthy();
  expect(screen.getByText(/This link has expired/)).toBeTruthy();
});

test('an invitation joins with a passkey, or with the provider', async () => {
  api.describeInvitation.mockResolvedValue({ name: 'Cy', email: 'cy@example.com', role: 'viewer', invitedBy: 'Ada' });
  renderApp('/invite/inv');
  expect(await screen.findByRole('heading', { name: 'Join Glint' })).toBeTruthy();
  expect(screen.getByText('Ada invited you to join as a Viewer.')).toBeTruthy();
  expect(screen.getByText('The invitation is for Cy, cy@example.com.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Continue with Acme SSO' }).getAttribute('href')).toBe(
    '/auth/oidc/acme/login?invite=inv',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create a passkey' }));
  await waitFor(() => expect(api.createPasskey).toHaveBeenCalledWith({ purpose: 'invite', token: 'inv' }));
  await waitFor(() => expect(api.assign).toHaveBeenCalledWith('/'));
  expect(api.describeInvitation).toHaveBeenCalledWith('inv');
  // It never asks who's signed in.
  expect(api.getCurrentUser).not.toHaveBeenCalled();
});

test('an invitation that no longer works says why', async () => {
  for (const [reason, title] of [
    ['link_expired', 'This invitation has expired'],
    ['link_used', 'This invitation was used'],
    ['link_invalid', "This invitation link doesn't work"],
    ['failed', "Glint couldn't open your invitation"],
  ] as [string, string][]) {
    api.describeInvitation.mockRejectedValue(new PasskeyError(reason));
    renderApp('/invite/old');
    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create a passkey' })).toBeNull();
    cleanup();
  }
});

test('an invitation link mangled in copying says it doesn’t work', async () => {
  api.describeInvitation.mockRejectedValue(new PasskeyError('link_invalid'));
  renderApp('/invite/inv/If you have questions');
  expect(await screen.findByText("This invitation link doesn't work")).toBeTruthy();
  expect(api.describeInvitation).toHaveBeenCalledWith('inv/If you have questions');
});

test('a passkey that fails leaves the invitation to try again', async () => {
  api.describeInvitation.mockResolvedValue({ name: 'Cy', email: 'cy@example.com', role: 'editor', invitedBy: '' });
  api.createPasskey.mockRejectedValue(new PasskeyError('cancelled'));
  renderApp('/invite/inv');
  expect(await screen.findByText('An admin invited you to join as an Editor.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Create a passkey' }));
  expect(await screen.findByText("You haven't joined yet")).toBeTruthy();
  expect(api.assign).not.toHaveBeenCalled();
});

test("signing in on an AI app's approval page goes back to it", async () => {
  vi.stubGlobal('location', { ...window.location, assign: api.assign, pathname: '/apps/authorize', search: '?client_id=glint-mcp' });
  renderApp('/apps/authorize?client_id=glint-mcp');
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
  await waitFor(() => expect(api.assign).toHaveBeenCalledWith('/apps/authorize?client_id=glint-mcp'));

  // The provider always comes back to /, so the page is remembered once, and only if it's in Glint.
  fireEvent.click(screen.getByRole('link', { name: 'Sign in with Acme SSO' }));
  expect(takeReturnPath()).toBe('/apps/authorize?client_id=glint-mcp');
  expect(takeReturnPath()).toBeNull();
  for (const elsewhere of ['//evil.example/x', 'https://evil.example', '/\\evil.example']) {
    sessionStorage.setItem('glint.signInReturn', elsewhere);
    expect(takeReturnPath()).toBeNull();
  }
});
