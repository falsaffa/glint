import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { EmailEncryption } from '../../gen/glint/v1/email_pb';
import { renderRoutes } from '../../test-utils';
import { EmailTab } from './EmailTab';

const api = vi.hoisted(() => ({
  getEmailSettings: vi.fn(),
  updateEmailSettings: vi.fn(),
  sendTestEmail: vi.fn(),
  deleteEmailSettings: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ emailClient: api }));

const saved = {
  server: 'smtp.example.com',
  port: 587,
  encryption: EmailEncryption.STARTTLS,
  username: 'glint',
  fromAddress: 'glint@example.com',
  fromName: 'Acme',
  replyTo: '',
  lastSentAt: timestampFromMs(Date.parse('2026-12-26T12:00:00Z')),
  problem: '',
};

beforeEach(() => {
  for (const call of Object.values(api)) {
    call.mockReset().mockResolvedValue({});
  }
});

const renderTab = (settings?: object, logged = false) => {
  api.getEmailSettings.mockResolvedValue({ settings, logged });
  renderRoutes([{ path: '*', element: <EmailTab /> }], '/settings/email');
  return screen.findByRole('textbox', { name: 'Server' });
};
const field = (name: string | RegExp) => screen.getByRole<HTMLInputElement>('textbox', { name });
const type = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
const password = () => screen.queryByLabelText<HTMLInputElement>(/^Password/);
const saveButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Save and send a test email' });

async function choose(encryption: RegExp) {
  fireEvent.click(screen.getByRole('combobox', { name: 'Encryption' }));
  fireEvent.click(await screen.findByRole('option', { name: encryption }));
}

test('sets up email, and says where the test went', async () => {
  api.updateEmailSettings.mockResolvedValue({ settings: saved, sentTo: 'ada@example.com' });
  type(await renderTab(), 'smtp.example.com');
  expect(screen.getByText("Email isn't set up")).toBeTruthy();
  expect(password()!.required).toBe(false);
  type(field('Username'), 'glint');
  expect(password()!.required).toBe(true);
  type(password()!, 'hush');
  type(field(/^From address/), 'glint@example.com');
  fireEvent.click(saveButton());
  expect(await screen.findByText('Sent a test email to ada@example.com')).toBeTruthy();
  expect(api.updateEmailSettings).toHaveBeenCalledWith({
    server: 'smtp.example.com',
    port: 587,
    encryption: EmailEncryption.STARTTLS,
    username: 'glint',
    password: 'hush',
    fromAddress: 'glint@example.com',
    fromName: 'Glint',
    replyTo: '',
  });
  // The password isn't kept on the page.
  expect(password()!.value).toBe('');
  expect(screen.queryByText("Email isn't set up")).toBeNull();
});

test('a password needs a username, and neither is needed', async () => {
  type(await renderTab(), 'smtp.example.com');
  type(field(/^From address/), 'glint@example.com');
  type(password()!, 'hush');
  expect(field(/^Username/).required).toBe(true);
  fireEvent.click(saveButton());
  expect(api.updateEmailSettings).not.toHaveBeenCalled();
  type(password()!, '');
  expect(field('Username').required).toBe(false);
  fireEvent.click(saveButton());
  await waitFor(() => expect(api.updateEmailSettings).toHaveBeenCalled());
  expect(api.updateEmailSettings.mock.calls[0]![0]).toMatchObject({ username: '', password: undefined });
});

test('removing the username doesn’t ask for a password', async () => {
  await renderTab(saved);
  type(field('Username'), '');
  expect(password()!.required).toBe(false);
  expect(screen.queryByText(/Enter it again/)).toBeNull();
});

test('says why nothing was saved, and keeps what was typed', async () => {
  api.updateEmailSettings.mockRejectedValue(
    new ConnectError('The mail server refused the username or password. It replied: 535 no', Code.InvalidArgument),
  );
  type(await renderTab(), 'smtp.example.com');
  type(field('Username'), 'glint');
  type(password()!, 'wrong');
  type(field(/^From address/), 'glint@example.com');
  fireEvent.click(saveButton());
  expect(await screen.findByText('Nothing was saved')).toBeTruthy();
  expect(screen.getByText(/refused the username or password/)).toBeTruthy();
  expect(password()!.value).toBe('wrong');
});

test('the port follows the encryption, unless someone typed their own', async () => {
  await renderTab();
  await choose(/^TLS/);
  expect(field(/^Port/).value).toBe('465');
  type(field(/^Port/), '2525');
  await choose(/^STARTTLS/);
  expect(field(/^Port/).value).toBe('2525');
});

test('without encryption there’s a warning, and no username is sent', async () => {
  await renderTab(saved);
  await choose(/^None/);
  expect(screen.getByText("Email won't be encrypted")).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'Username' })).toBeNull();
  expect(password()).toBeNull();
  fireEvent.click(saveButton());
  await waitFor(() => expect(api.updateEmailSettings).toHaveBeenCalled());
  expect(api.updateEmailSettings.mock.calls[0]![0]).toMatchObject({ username: '', password: undefined, port: 25 });
});

test('the saved password is kept, until the server or username changes', async () => {
  await renderTab(saved);
  expect(password()!.required).toBe(false);
  expect(screen.getByText('Leave it empty to keep the current one.')).toBeTruthy();
  type(field('From name'), 'Glint');
  fireEvent.click(saveButton());
  await waitFor(() => expect(api.updateEmailSettings).toHaveBeenCalled());
  expect(api.updateEmailSettings.mock.calls[0]![0]).toMatchObject({ password: undefined, fromName: 'Glint' });
});

test('changing the server asks for the password again', async () => {
  type(await renderTab(saved), 'smtp.example.org');
  expect(password()!.required).toBe(true);
  expect(screen.getByText(/Enter it again/)).toBeTruthy();
});

test('shows the last problem, and sends another test', async () => {
  const problem = 'The mail server refused the username or password.';
  await renderTab({ ...saved, problem, problemAt: saved.lastSentAt });
  expect(screen.getByText(problem)).toBeTruthy();
  api.sendTestEmail.mockResolvedValue({ settings: saved, sentTo: 'ada@example.com' });
  fireEvent.click(screen.getByRole('button', { name: 'Send a test email' }));
  expect(await screen.findByText('Sent a test email to ada@example.com')).toBeTruthy();
  expect(screen.queryByText(problem)).toBeNull();
  expect(screen.getByText(/^Glint last sent an email on/)).toBeTruthy();
});

test('a test goes out with the saved settings, so not while others are typed', async () => {
  type(await renderTab(saved), 'smtp.example.org');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send a test email' }).disabled).toBe(true);
});

test('removing asks first', async () => {
  await renderTab(saved);
  fireEvent.click(screen.getByRole('button', { name: 'Remove…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Remove the email settings?' });
  expect(api.deleteEmailSettings).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
  expect(await screen.findByText("Email isn't set up")).toBeTruthy();
  expect(field(/^Server/).value).toBe('');
});

test('says when emails go to the log', async () => {
  await renderTab(undefined, true);
  expect(screen.getByText(/writes emails to its log instead/)).toBeTruthy();
});
