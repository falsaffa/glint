import { Code, ConnectError } from '@connectrpc/connect';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { renderRoutes } from '../../test-utils';
import { AuthorizePage } from './AuthorizePage';

const api = vi.hoisted(() => ({
  describeAuthorization: vi.fn(),
  authorize: vi.fn(),
  assign: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ appClient: api }));

const query =
  '?response_type=code&client_id=glint-mcp&redirect_uri=http%3A%2F%2Flocalhost%3A4100%2Fcallback&scope=read+change&state=s&code_challenge=c&code_challenge_method=S256';
const request = {
  responseType: 'code',
  clientId: 'glint-mcp',
  redirectUri: 'http://localhost:4100/callback',
  scope: 'read change',
  state: 's',
  codeChallenge: 'c',
  codeChallengeMethod: 'S256',
  resource: '',
};

beforeEach(() => {
  for (const call of Object.values(api)) {
    call.mockReset();
  }
  api.describeAuthorization.mockResolvedValue({ appName: 'Claude Code', appAddress: 'this computer', asksToChange: true, asksToRemember: true, asksToReview: false });
  api.authorize.mockResolvedValue({ redirectUrl: 'http://localhost:4100/callback?code=abc' });
  vi.stubGlobal('location', { ...window.location, assign: api.assign });
});

function renderPage(search = query) {
  return renderRoutes([{ path: '/apps/authorize', element: <AuthorizePage /> }], `/apps/authorize${search}`);
}

test('says which app asks, and allows it to make changes', async () => {
  renderPage();
  expect(await screen.findByRole('heading', { name: 'Allow Claude Code to use Glint?' })).toBeTruthy();
  expect(screen.getByText(/From this computer/)).toBeTruthy();
  expect(api.describeAuthorization).toHaveBeenCalledWith({ request });
  fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
  await waitFor(() => expect(api.authorize).toHaveBeenCalledWith({ request, allow: true, change: true, remember: true, review: false }));
  await waitFor(() => expect(api.assign).toHaveBeenCalledWith('http://localhost:4100/callback?code=abc'));
});

test('unticking Make changes allows it only to read', async () => {
  renderPage();
  fireEvent.click(await screen.findByRole('checkbox', { name: /Make changes/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
  await waitFor(() => expect(api.authorize).toHaveBeenCalledWith({ request, allow: true, change: false, remember: true, review: false }));
});

test('remembering is allowed at first, and can be unticked', async () => {
  renderPage();
  fireEvent.click(await screen.findByRole('checkbox', { name: /Remember what you tell it/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
  await waitFor(() => expect(api.authorize).toHaveBeenCalledWith({ request, allow: true, change: true, remember: false, review: false }));
});

test('reviewing context for everyone has to be ticked, and only admins are asked', async () => {
  renderPage();
  await screen.findByRole('checkbox', { name: /Make changes/ });
  expect(screen.queryByRole('checkbox', { name: /Review context/ })).toBeNull();
  cleanup();

  api.describeAuthorization.mockResolvedValue({ appName: 'Claude', appAddress: 'claude.ai', asksToChange: false, asksToRemember: true, asksToReview: true });
  renderPage();
  const review = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Review context for everyone' });
  expect(review.checked).toBe(false);
  expect(screen.getByText(/Every connected AI app uses what you approve/)).toBeTruthy();
  fireEvent.click(review);
  fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
  await waitFor(() => expect(api.authorize).toHaveBeenCalledWith({ request, allow: true, change: true, remember: true, review: true }));
});

test("an app that only reads isn't offered changes, and can be refused", async () => {
  api.describeAuthorization.mockResolvedValue({ appName: 'Reader', appAddress: 'claude.ai', asksToChange: false, asksToRemember: false });
  renderPage();
  await screen.findByRole('heading', { name: 'Allow Reader to use Glint?' });
  expect(screen.queryByRole('checkbox', { name: /Make changes/ })).toBeNull();
  expect(screen.queryByRole('checkbox', { name: /Remember/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: "Don't allow" }));
  await waitFor(() => expect(api.authorize).toHaveBeenCalledWith({ request, allow: false, change: true, remember: true, review: false }));
  expect(api.assign).toHaveBeenCalled();
});

test('a request Glint refuses is explained, and nothing goes back to the app', async () => {
  api.describeAuthorization.mockRejectedValue(
    new ConnectError('The app asked to go back to an address it hasn’t named as its own.', Code.InvalidArgument),
  );
  renderPage();
  expect(await screen.findByText("This app can't connect")).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  expect(api.authorize).not.toHaveBeenCalled();
  expect(api.assign).not.toHaveBeenCalled();
});
