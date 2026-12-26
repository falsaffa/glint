import type { APIRequestContext } from '@playwright/test';

import { call, signIn } from '../support/api.ts';
import { expect, madeUpWord, test } from '../support/test.ts';

/** What the server lists. It leaves out what's false. */
interface Page {
  notifications: { id: string; title: string; read?: boolean }[];
  more?: boolean;
}

/** Invites someone as the admin, and has them join. Their context is signed in as them. */
async function join(admin: APIRequestContext, theirs: APIRequestContext, name: string, role: string) {
  const person = { name, email: `${name}@example.com` };
  const { link } = await call<{ link: string }>(admin, 'SettingsService/CreateInvitation', { ...person, role });
  await signIn(theirs, person, link);
  const { user } = await call<{ user: { id: string } }>(theirs, 'SessionService/GetCurrentUser');
  return user;
}

test('the bell tells an admin who joined and whose role changed, and leads to them', async ({ page, request, playwright }) => {
  const [newcomer, colleague] = [madeUpWord(), madeUpWord()];
  const [theirs, colleagues] = [await playwright.request.newContext(), await playwright.request.newContext()];
  const { id } = await join(request, theirs, newcomer, 'ROLE_VIEWER');
  const other = await join(request, colleagues, colleague, 'ROLE_ADMIN');
  await call(colleagues, 'SettingsService/UpdateUser', { id, role: 'ROLE_EDITOR' });
  // Ada did this herself, so she isn't told.
  await call(request, 'SettingsService/UpdateUser', { id, role: 'ROLE_VIEWER' });

  await page.goto('/');
  const bell = page.getByRole('button', { name: /^Notifications/ });
  await expect(bell).toHaveAccessibleName(/\d+ unread$/);
  await bell.click();
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  // Other tests' people join too, so these are found by their made-up names.
  const about = panel.getByRole('link', { name: newcomer });
  await expect(about).toHaveText([
    new RegExp(`${colleague} made ${newcomer} an Editor.*Was a Viewer`),
    new RegExp(`${newcomer} joined Glint.*As a Viewer, invited by Ada`),
  ]);

  // Seen for a moment, it turns read, and stays so.
  const saved = page.waitForResponse('**/glint.v1.NotificationService/MarkNotificationsRead');
  const joined = about.filter({ hasText: 'joined' });
  await joined.scrollIntoViewIfNeeded();
  await expect(joined.getByRole('img', { name: 'Read', exact: true })).toBeAttached();
  await saved;
  await page.reload();
  await bell.click();
  await expect(joined.getByRole('img', { name: 'Read', exact: true })).toBeAttached();

  await joined.click();
  await expect(page).toHaveURL(`/settings/users/${id}`);
  await expect(panel).toBeHidden();
  const row = page.getByRole('row', { name: new RegExp(newcomer) });
  await expect(row).toHaveAttribute('aria-current', 'true');
  await expect(row).toBeInViewport();

  await call(request, 'SettingsService/DeactivateUser', { id: other.id });
  await theirs.dispose();
  await colleagues.dispose();
});

test('notifications are read as they are scrolled to, or all at once, and older ones stay', async ({ browser, request, playwright, problems }) => {
  const [person, colleague] = [madeUpWord(), madeUpWord()];
  const [theirs, colleagues] = [await playwright.request.newContext(), await playwright.request.newContext()];
  const { id } = await join(request, theirs, person, 'ROLE_VIEWER');
  const other = await join(request, colleagues, colleague, 'ROLE_ADMIN');
  // More than the panel loads at once.
  const changes = 24;
  for (let i = 0; i < changes; i++) {
    await call(request, 'SettingsService/UpdateUser', { id, role: i % 2 === 0 ? 'ROLE_EDITOR' : 'ROLE_VIEWER' });
  }

  const context = await browser.newContext({ storageState: await colleagues.storageState() });
  problems.watch(context);
  const page = await context.newPage();
  await page.goto('/');
  const bell = page.getByRole('button', { name: /^Notifications/ });
  await bell.click();
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  const about = panel.getByRole('link', { name: person });
  const read = about.filter({ has: page.getByRole('img', { name: 'Read', exact: true }) });
  await expect(about.first()).toBeInViewport();
  await expect(read).not.toHaveCount(0);
  // Those further down wait to be seen.
  expect(await read.count()).toBeLessThan(12);

  // Down to the oldest, which loads on the way.
  const list = panel.getByRole('list').locator('..');
  await expect(async () => {
    await list.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
    await expect(about).toHaveCount(changes, { timeout: 100 });
  }).toPass();
  await about.last().scrollIntoViewIfNeeded();
  await expect(about.last().getByRole('img', { name: 'Read', exact: true })).toBeAttached();
  expect(await read.count()).toBeLessThan(changes);

  await panel.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(read).toHaveCount(changes);
  // They're all saved as read, and all still there. Other tests' may have come before them since.
  const kept: boolean[] = [];
  for (let before = '', more = true; more; ) {
    const page = await call<Page>(colleagues, 'NotificationService/ListNotifications', { before });
    kept.push(...page.notifications.filter(({ title }) => title.includes(person)).map((one) => one.read ?? false));
    before = page.notifications.at(-1)!.id;
    more = page.more ?? false;
  }
  expect(kept).toEqual(Array(changes).fill(true));

  await call(request, 'SettingsService/DeactivateUser', { id: other.id });
  await context.close();
  await theirs.dispose();
  await colleagues.dispose();
});

test('everyone has the bell, and only admins are told who has access', async ({ viewerPage, request, playwright }) => {
  const theirs = await playwright.request.newContext();
  const newcomer = madeUpWord();
  const { id } = await join(request, theirs, newcomer, 'ROLE_VIEWER');
  await viewerPage.goto('/');
  await expect(viewerPage.getByRole('link', { name: 'Browse' })).toBeVisible();
  const bell = viewerPage.getByRole('button', { name: /^Notifications/ });
  await expect(bell).toHaveAccessibleName('Notifications');
  await bell.click();
  const panel = viewerPage.getByRole('dialog', { name: 'Notifications' });
  await expect(panel.getByText('No notifications yet')).toBeVisible();
  await expect(panel.getByRole('link')).toHaveCount(0);
  await call(request, 'SettingsService/DeactivateUser', { id });
  await theirs.dispose();
});
