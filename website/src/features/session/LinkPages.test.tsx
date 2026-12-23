import { Code, ConnectError } from '@connectrpc/connect';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { App } from '../../App';
import { renderRoutes } from '../../test-utils';

const api = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getChartColors: vi.fn(),
  listSignInProviders: vi.fn(),
  isSetUp: vi.fn(),
  describeLink: vi.fn(),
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
  createPasskey: api.createPasskey,
  signInWithPasskey: api.signInWithPasskey,
}));

const { PasskeyError } = await import('../../api/passkeys');

beforeEach(() => {
  for (const call of Object.values(api)) {
    call.mockReset();
  }
  api.getCurrentUser.mockRejectedValue(new ConnectError('', Code.Unauthenticated));
  api.getChartColors.mockResolvedValue({});
  api.listSignInProviders.mockResolvedValue([{ name: 'pocketid', label: 'PocketID', issuer: 'pocketid' }]);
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
  expect(screen.getByRole('link', { name: 'Continue with PocketID' }).getAttribute('href')).toBe(
    '/auth/pocketid/login?setup=the-token',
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
  expect(screen.getByRole('link', { name: 'Continue with PocketID' }).getAttribute('href')).toBe(
    '/auth/pocketid/login?link=abc',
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
