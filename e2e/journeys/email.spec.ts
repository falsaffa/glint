import type { APIRequestContext } from '@playwright/test';

import { call } from '../support/api.ts';
import { startMailServer } from '../support/mail.ts';
import { addPasskeyDevice } from '../support/passkeys.ts';
import { admin } from '../support/settings.ts';
import { expect, madeUpWord, test } from '../support/test.ts';

// There's one set of email settings, so these take turns.
const alone = { lock: 'email settings' };

// Whatever a test before left, each begins without email.
const startWithout = (request: APIRequestContext) => call(request, 'EmailService/DeleteEmailSettings');

test('an admin sets up email, and someone joins from the invitation it sends', alone, async ({ page, browser, request, problems }) => {
  await startWithout(request);
  const mail = await startMailServer();
  try {
    // Settings › Users says that it's missing, and leads there.
    await page.goto('/settings/users');
    await page.getByRole('link', { name: 'set up email' }).click();
    await expect(page.getByRole('tab', { name: 'Email', selected: true })).toBeVisible();
    await expect(page.getByText("Email isn't set up")).toBeVisible();

    await page.getByRole('textbox', { name: 'Server' }).fill('127.0.0.1');
    await page.getByRole('combobox', { name: 'Encryption' }).click();
    await page.getByRole('option', { name: /^None/ }).click();
    await expect(page.getByText("Email won't be encrypted")).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Port' })).toHaveValue('25');
    await page.getByRole('textbox', { name: 'Port' }).fill(String(mail.port));
    await page.getByRole('textbox', { name: 'From address' }).fill('glint@example.com');
    await page.getByRole('button', { name: 'Save and send a test email' }).click();
    await expect(page.getByText(`Sent a test email to ${admin.email}`)).toBeVisible();
    expect(mail.to(admin.email)).toMatchObject([{ from: 'glint@example.com', subject: 'Test email from Glint' }]);

    // The next invitation is emailed, with nothing restarted.
    const word = madeUpWord();
    const person = { name: word, email: `${word}@example.com` };
    await page.getByRole('tab', { name: 'Users' }).click();
    await page.getByRole('button', { name: 'Invite' }).click();
    const dialog = page.getByRole('dialog', { name: 'Invite someone' });
    await dialog.getByRole('textbox', { name: 'Name' }).fill(person.name);
    await dialog.getByRole('textbox', { name: 'Email' }).fill(person.email);
    await dialog.getByRole('button', { name: 'Send invitation' }).click();
    await expect(page.getByText(`Sent an invitation to ${person.email}`)).toBeVisible();
    const [invitation] = mail.to(person.email);
    const link = /http\S+\/invite\/\S+/.exec(invitation?.text ?? '')?.[0];
    expect(link, 'the email has a link').toBeTruthy();

    // It lets them join, in their own browser.
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    problems.watch(context);
    const theirs = await context.newPage();
    await addPasskeyDevice(theirs);
    await theirs.goto(link!);
    await theirs.getByRole('button', { name: 'Create a passkey' }).click();
    await expect(theirs.getByRole('button', { name: new RegExp(person.name) })).toBeVisible();
    await context.close();

    // Removed, Glint has no email again.
    await page.getByRole('tab', { name: 'Email' }).click();
    await expect(page.getByText(/^Glint last sent an email on/)).toBeVisible();
    await page.getByRole('button', { name: 'Remove…' }).click();
    await page.getByRole('dialog', { name: 'Remove the email settings?' }).getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByText("Email isn't set up")).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Server' })).toHaveValue('');
  } finally {
    await startWithout(request);
    await mail.stop();
  }
});

test('email settings that don’t work aren’t saved, and Glint says why', alone, async ({ page, request, problems }) => {
  await startWithout(request);
  await page.goto('/settings/email');
  await page.getByRole('textbox', { name: 'Server' }).fill('127.0.0.1');
  // Nothing listens there.
  await page.getByRole('textbox', { name: 'Port' }).fill('1');
  await page.getByRole('textbox', { name: 'From address' }).fill('glint@example.com');
  await page.getByRole('button', { name: 'Save and send a test email' }).click();
  await expect(page.getByText('Nothing was saved')).toBeVisible();
  await expect(page.getByText(/Glint can't reach 127\.0\.0\.1 on port 1/)).toBeVisible();
  problems.expect(/error response: 400 .*UpdateEmailSettings$/);
  // What was typed is still there, and nothing is saved.
  await expect(page.getByRole('textbox', { name: 'From address' })).toHaveValue('glint@example.com');
  await page.reload();
  await expect(page.getByText("Email isn't set up")).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Server' })).toHaveValue('');
});

test('the password can be seen before there’s a username, and goes away without encryption', alone, async ({ page, request }) => {
  await startWithout(request);
  await page.goto('/settings/email');
  const username = page.getByRole('textbox', { name: 'Username' });
  const password = page.getByRole('textbox', { name: 'Password' });
  await expect(username).toHaveValue('');
  await expect(password).toBeVisible();

  await page.getByRole('combobox', { name: 'Encryption' }).click();
  await page.getByRole('option', { name: /^None/ }).click();
  await expect(page.getByText("Email won't be encrypted")).toBeVisible();
  await expect(username).toBeHidden();
  await expect(password).toBeHidden();
});
