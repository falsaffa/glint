import { call, signIn } from '../support/api.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { addPasskeyDevice } from '../support/passkeys.ts';
import { expect, madeUpWord, test } from '../support/test.ts';

/** Someone new, invited as an editor, who hasn't joined yet. */
function newPerson() {
  const word = madeUpWord();
  return { email: `${word}@example.com`, name: word };
}

test('someone adds a passkey on their Account page, and signs in with it', async ({ browser, request, problems }) => {
  const person = newPerson();
  const { link } = await call<{ link: string }>(request, 'SettingsService/CreateInvitation', { ...person, role: 'ROLE_EDITOR' });

  // Their own browser, on a device that keeps passkeys.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  problems.watch(context);
  const page = await context.newPage();
  await addPasskeyDevice(page);

  // They join with the provider.
  await page.goto(link);
  await page.getByRole('link', { name: 'Continue with Acme SSO' }).click();
  await expect(page.getByRole('link', { name: /^Continue as/ })).toBeVisible();
  const authorize = new URL(page.url());
  authorize.searchParams.set('email', person.email);
  authorize.searchParams.set('name', person.name);
  await page.goto(authorize.href);
  const menu = page.getByRole('button', { name: new RegExp(person.name) });
  await expect(menu).toBeVisible();

  await chooseFromMenu(menu, 'Account');
  await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeVisible();
  // The provider they joined with is linked already.
  await expect(page.getByText(`${person.email} · last used`, { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByRole('table', { name: 'Passkeys' }).getByText('Passkey 1')).toBeVisible();

  // Signed out, the passkey signs them in, with nothing to type.
  await chooseFromMenu(menu, 'Sign out');
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByRole('link', { name: 'Browse' })).toBeVisible();
  await expect(menu).toBeVisible();
  await context.close();
});

test("an admin's sign-in link lets someone add a passkey, once", async ({ page, browser, playwright, request, problems }) => {
  // They joined with the provider.
  const person = newPerson();
  const { link } = await call<{ link: string }>(request, 'SettingsService/CreateInvitation', { ...person, role: 'ROLE_EDITOR' });
  const theirs = await playwright.request.newContext();
  await signIn(theirs, person, link);
  await theirs.dispose();

  // The admin makes them a sign-in link, to send another way.
  await page.goto('/settings/users');
  const row = page.getByRole('row', { name: new RegExp(person.name) });
  await expect(row.getByText('Acme SSO', { exact: true })).toBeVisible();
  await chooseFromMenu(row.getByRole('button', { name: `Actions for ${person.name}` }), 'Make a sign-in link…');
  const dialog = page.getByRole('dialog', { name: `Sign-in link for ${person.name}` });
  await dialog.getByRole('button', { name: 'Make the link' }).click();
  const signInLink = await dialog.getByRole('textbox', { name: 'Sign-in link' }).inputValue();

  // In their own browser, on a device that keeps passkeys, it adds one and signs them in.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  problems.watch(context);
  const theirPage = await context.newPage();
  await addPasskeyDevice(theirPage);
  await theirPage.goto(signInLink);
  await expect(theirPage.getByText(`Hi ${person.name}.`, { exact: false })).toBeVisible();
  await theirPage.getByRole('button', { name: 'Create a passkey' }).click();
  await expect(theirPage.getByRole('link', { name: 'Browse' })).toBeVisible();
  await expect(theirPage.getByRole('button', { name: new RegExp(person.name) })).toBeVisible();

  // It works only once.
  await theirPage.goto(signInLink);
  await expect(theirPage.getByText("This sign-in link doesn't work")).toBeVisible();
  problems.expect(/error response: 404 .*\/auth\/links\//);
  await context.close();

  await page.reload();
  await expect(row.getByText('1 passkey · Acme SSO')).toBeVisible();
});
