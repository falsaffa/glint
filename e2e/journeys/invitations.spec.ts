import { call } from '../support/api.ts';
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
  await page.getByRole('link', { name: 'Sign in with PocketID' }).click();
  await signInAsThem();
  await expect(page.getByText('you need to open the link in your invitation to join')).toBeVisible();
  // Nobody is signed in yet, and Glint is told so.
  problems.expect(/error response: 401 .*(GetCurrentUser|GetChartColors)$/);

  await page.goto(link);
  await signInAsThem();
  await expect(page.getByRole('link', { name: 'Browse' })).toBeVisible();
  await expect(page.getByRole('button', { name: new RegExp(person.name) })).toBeVisible();
  await context.close();
});
