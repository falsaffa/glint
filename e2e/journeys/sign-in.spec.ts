import { chooseFromMenu } from '../support/menu.ts';
import { admin } from '../support/settings.ts';
import { expect, test } from '../support/test.ts';

test.use({ storageState: { cookies: [], origins: [] } });

test('signing in opens Glint, and signing out ends it', async ({ page, problems }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in with Acme SSO' }).click();
  await page.getByRole('link', { name: `Continue as ${admin.name}` }).click();
  await expect(page.getByRole('link', { name: 'Browse' })).toBeVisible();
  // Before signing in, Glint asks who is signed in, and is told nobody is.
  problems.expect(/error response: 401 .*(GetCurrentUser|GetChartColors)$/);

  await chooseFromMenu(page.getByRole('button', { name: new RegExp(admin.name) }), 'Sign out');
  await expect(page.getByRole('link', { name: 'Sign in with Acme SSO' })).toBeVisible();
  await page.goto('/browse');
  await expect(page.getByRole('link', { name: 'Sign in with Acme SSO' })).toBeVisible();
  problems.expect(/error response: 401 .*(GetCurrentUser|GetChartColors)$/);
});
