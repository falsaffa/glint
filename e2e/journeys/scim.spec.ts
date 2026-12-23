import { call } from '../support/api.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { expect, madeUpWord, test } from '../support/test.ts';

// Each test sets up SCIM for Acme SSO, whose new token replaces the last.
test.describe.configure({ mode: 'serial' });

test('an identity provider deactivates someone through SCIM, and Glint signs them out', async ({
  page,
  browser,
  request,
  problems,
}) => {
  // Someone joins with Acme SSO, in a browser of their own.
  const word = madeUpWord();
  const person = { email: `${word}@example.com`, name: word };
  const { link } = await call<{ link: string }>(request, 'SettingsService/CreateInvitation', { ...person, role: 'ROLE_VIEWER' });
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  problems.watch(context);
  const theirs = await context.newPage();
  await theirs.goto(link);
  await theirs.getByRole('link', { name: 'Continue with Acme SSO' }).click();
  await expect(theirs.getByRole('link', { name: /^Continue as/ })).toBeVisible();
  const authorize = new URL(theirs.url());
  authorize.searchParams.set('email', person.email);
  authorize.searchParams.set('name', person.name);
  await theirs.goto(authorize.href);
  await expect(theirs.getByRole('link', { name: 'Browse' })).toBeVisible();

  // The admin sets up SCIM, and copies its address and token into the provider.
  await page.goto('/settings/sign-in');
  const row = page.getByRole('row', { name: /Acme SSO/ });
  await chooseFromMenu(row.getByRole('button', { name: 'Actions for Acme SSO' }), 'Set up SCIM…');
  const dialog = page.getByRole('dialog', { name: 'SCIM for Acme SSO' });
  await dialog.getByRole('button', { name: 'Make a token' }).click();
  const token = (await dialog.getByLabel('Token', { exact: true }).textContent()) ?? '';
  const address = (await dialog.getByLabel('SCIM address', { exact: true }).textContent()) ?? '';
  expect(token).toMatch(/^glint_scim_/);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(row.getByText('Manages 0 people')).toBeVisible();

  // The provider finds them by email, as Okta does, and links them.
  const scim = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/scim+json' };
  const found = await request.get(`${address}/Users`, {
    headers: scim,
    params: { filter: `userName eq "${person.email}"` },
  });
  expect((await found.json()).totalResults).toBe(0);
  const added = await request.post(`${address}/Users`, {
    headers: scim,
    data: { schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: person.email, active: true },
  });
  expect(added.status()).toBe(201);
  const { id } = await added.json();
  await page.reload();
  await expect(row.getByText('Manages 1 person')).toBeVisible();

  // Unassigned there, they're deactivated, and signed out of Glint at once.
  const patched = await request.patch(`${address}/Users/${id}`, {
    headers: scim,
    data: {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
      Operations: [{ op: 'replace', value: { active: false } }],
    },
  });
  expect(patched.status()).toBe(200);
  await theirs.reload();
  await expect(theirs.getByRole('link', { name: 'Sign in with Acme SSO' })).toBeVisible();
  problems.expect(/error response: 401 .*(GetCurrentUser|GetChartColors)$/);
  await context.close();

  // The admin sees who did it.
  await page.goto('/settings/users');
  const them = page.getByRole('row', { name: new RegExp(person.name) });
  await expect(them.getByText('Deactivated')).toBeVisible();
  await expect(them.getByText('Managed by Acme SSO')).toBeVisible();

  // Turned off, the token no longer works.
  await page.goto('/settings/sign-in');
  await chooseFromMenu(row.getByRole('button', { name: 'Actions for Acme SSO' }), 'Turn off SCIM');
  await expect(row.getByText('Off', { exact: true })).toBeVisible();
  const refused = await request.get(`${address}/Users`, { headers: scim });
  expect(refused.status()).toBe(401);
});

test('an identity provider adds someone through SCIM, who signs in with no invitation', async ({
  page,
  browser,
  request,
  problems,
}) => {
  await page.goto('/settings/sign-in');
  const row = page.getByRole('row', { name: /Acme SSO/ });
  await chooseFromMenu(row.getByRole('button', { name: 'Actions for Acme SSO' }), 'Set up SCIM…');
  const dialog = page.getByRole('dialog', { name: 'SCIM for Acme SSO' });
  await dialog.getByRole('checkbox', { name: 'Add the people it assigns Glint to' }).check();
  await dialog.getByRole('combobox', { name: 'As' }).click();
  await page.getByRole('option', { name: 'Editors' }).click();
  await dialog.getByRole('button', { name: 'Make a token' }).click();
  const token = (await dialog.getByLabel('Token', { exact: true }).textContent()) ?? '';
  const address = (await dialog.getByLabel('SCIM address', { exact: true }).textContent()) ?? '';
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(row.getByText('Adds people as Editors')).toBeVisible();

  // The provider adds someone new, with its own ID for them, which is their subject there.
  const word = madeUpWord();
  const person = { email: `${word}@example.com`, name: `${word} Lee` };
  const added = await request.post(`${address}/Users`, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/scim+json' },
    data: {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: person.email,
      externalId: person.email,
      name: { givenName: word, familyName: 'Lee' },
      active: true,
    },
  });
  expect(added.status()).toBe(201);

  // They sign in with Acme SSO, with no invitation.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  problems.watch(context);
  const theirs = await context.newPage();
  await theirs.goto('/');
  await theirs.getByRole('link', { name: 'Sign in with Acme SSO' }).click();
  await expect(theirs.getByRole('link', { name: /^Continue as/ })).toBeVisible();
  const authorize = new URL(theirs.url());
  authorize.searchParams.set('email', person.email);
  authorize.searchParams.set('name', person.name);
  await theirs.goto(authorize.href);
  await expect(theirs.getByRole('link', { name: 'Browse' })).toBeVisible();
  await expect(theirs.getByRole('button', { name: new RegExp(person.name) })).toBeVisible();
  // Before they signed in, Glint asked who they were.
  problems.expect(/error response: 401 .*(GetCurrentUser|GetChartColors)$/);
  await context.close();

  // The admin sees them as an Editor, whom Acme SSO manages.
  await page.goto('/settings/users');
  const them = page.getByRole('row', { name: new RegExp(person.name) });
  await expect(them.getByRole('combobox', { name: `Role of ${person.name}` })).toHaveValue('Editor');
  await expect(them.getByText('Managed by Acme SSO')).toBeVisible();

  await page.goto('/settings/sign-in');
  await chooseFromMenu(row.getByRole('button', { name: 'Actions for Acme SSO' }), 'Turn off SCIM');
  await expect(row.getByText('Off', { exact: true })).toBeVisible();
});
