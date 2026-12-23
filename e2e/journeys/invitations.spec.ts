import { call } from '../support/api.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { addPasskeyDevice } from '../support/passkeys.ts';
import { expect, madeUpWord, test } from '../support/test.ts';

test("joining takes the invitation's link, not only the invited email", async ({ browser, request, problems }) => {
  const word = madeUpWord();
  const person = { email: `${word}@example.com`, name: word };
  const { link } = await call<{ link: string }>(request, 'SettingsService/CreateInvitation', { ...person, role: 'ROLE_VIEWER' });

  // Their own browser, where nobody has signed in.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  problems.watch(context);
  const page = await context.newPage();
  const signInAsThem = async () => {
    await expect(page.getByRole('link', { name: /^Continue as/ })).toBeVisible();
    const authorize = new URL(page.url());
    authorize.searchParams.set('email', person.email);
    authorize.searchParams.set('name', person.name);
    await page.goto(authorize.href);
  };

  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in with Acme SSO' }).click();
  await signInAsThem();
  await expect(page.getByText('If you have an invitation, open its link to join')).toBeVisible();
  // Nobody is signed in yet, and Glint is told so.
  problems.expect(/error response: 401 .*(GetCurrentUser|GetChartColors)$/);

  // The link opens Glint's own page, which says what it's for.
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Join Glint' })).toBeVisible();
  await expect(page.getByText('invited you to join as a Viewer')).toBeVisible();
  await page.getByRole('link', { name: 'Continue with Acme SSO' }).click();
  await signInAsThem();
  await expect(page.getByRole('link', { name: 'Browse' })).toBeVisible();
  await expect(page.getByRole('button', { name: new RegExp(person.name) })).toBeVisible();

  // It works only once.
  await page.goto(link);
  await expect(page.getByText('This invitation was used')).toBeVisible();
  problems.expect(/error response: 404 .*\/auth\/invitations\//);
  await context.close();
});

test('someone joins with a passkey, with nothing else to set up', async ({ page, browser, request, problems }) => {
  const word = madeUpWord();
  const person = { email: `${word}@example.com`, name: word };
  const { link } = await call<{ link: string }>(request, 'SettingsService/CreateInvitation', { ...person, role: 'ROLE_EDITOR' });

  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  problems.watch(context);
  const theirs = await context.newPage();
  await addPasskeyDevice(theirs);
  await theirs.goto(link);
  await expect(theirs.getByText(`The invitation is for ${person.name}, ${person.email}.`)).toBeVisible();
  await theirs.getByRole('button', { name: 'Create a passkey' }).click();
  const menu = theirs.getByRole('button', { name: new RegExp(person.name) });
  await expect(menu).toBeVisible();
  await expect(theirs.getByRole('link', { name: 'Browse' })).toBeVisible();

  // Signed out, the passkey signs them in again.
  await chooseFromMenu(menu, 'Sign out');
  await theirs.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(menu).toBeVisible();
  await context.close();

  // The admin sees them as an Editor who signs in with a passkey.
  await page.goto('/settings/users');
  const row = page.getByRole('row', { name: new RegExp(person.name) });
  await expect(row.getByText('1 passkey', { exact: true })).toBeVisible();
  await expect(row.getByRole('combobox', { name: `Role of ${person.name}` })).toHaveValue('Editor');
});
