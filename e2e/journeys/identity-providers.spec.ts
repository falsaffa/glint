import type { Page } from '@playwright/test';

import { chooseFromMenu } from '../support/menu.ts';
import { client } from '../support/provider.ts';
import { admin, providerURL } from '../support/settings.ts';
import { expect, test } from '../support/test.ts';

/** Fills in Settings › Sign-in's dialog for adding an identity provider. */
async function addProvider(page: Page, name: string, issuer: string) {
  await page.goto('/settings/sign-in');
  await page.getByRole('button', { name: 'Add an identity provider' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add an identity provider' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('textbox', { name: 'Issuer' }).fill(issuer);
  await dialog.getByRole('textbox', { name: 'Client ID' }).fill(client.id);
  await dialog.getByLabel('Client secret').fill(client.secret);
  await dialog.getByRole('button', { name: 'Add provider' }).click();
  return dialog;
}

test('an admin adds an identity provider, which the sign-in page offers until it’s turned off', async ({
  page,
  browser,
  problems,
}) => {
  await addProvider(page, 'Second SSO', `${providerURL}/second`);
  const row = page.getByRole('row', { name: /Second SSO/ });
  await expect(row.getByText('On', { exact: true })).toBeVisible();
  await expect(row.getByText('0 people')).toBeVisible();

  // Someone who isn't signed in can use it at once. Ada has no account there, so she's refused.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  problems.watch(context);
  const theirs = await context.newPage();
  await theirs.goto('/');
  await theirs.getByRole('link', { name: 'Sign in with Second SSO' }).click();
  await theirs.getByRole('link', { name: `Continue as ${admin.name}` }).click();
  await expect(theirs.getByText("You haven't been invited")).toBeVisible();
  // Signed out, Glint asks who they are.
  problems.expect(/error response: 401 .*(GetCurrentUser|GetChartColors)$/);

  // Turned off, it's gone from the sign-in page, and the other provider stays.
  await chooseFromMenu(row.getByRole('button', { name: 'Actions for Second SSO' }), 'Turn off');
  // In the Sign-in column, since SCIM's says Off all along.
  await expect(row.getByRole('cell').nth(1)).toHaveText('Off');
  await theirs.goto('/');
  await expect(theirs.getByRole('link', { name: 'Sign in with Acme SSO' })).toBeVisible();
  await expect(theirs.getByRole('link', { name: 'Sign in with Second SSO' })).toHaveCount(0);
  problems.expect(/error response: 401 .*(GetCurrentUser|GetChartColors)$/);
  await context.close();

  await chooseFromMenu(row.getByRole('button', { name: 'Actions for Second SSO' }), 'Remove…');
  await page.getByRole('dialog', { name: 'Remove Second SSO?' }).getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('row', { name: /Second SSO/ })).toHaveCount(0);
});

test('Glint doesn’t add an identity provider it can’t read', async ({ page, problems }) => {
  const dialog = await addProvider(page, 'Nowhere SSO', `${providerURL}/nowhere`);
  await expect(dialog.getByText("The provider wasn't added")).toBeVisible();
  await expect(dialog.getByText(/Glint couldn't read the provider's settings/)).toBeVisible();
  problems.expect(/error response: 400 .*CreateIdentityProvider$/);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('row', { name: /Nowhere SSO/ })).toHaveCount(0);
});
