import type { Page } from '@playwright/test';

import { call } from '../support/api.ts';
import { expect, test } from '../support/test.ts';

/** A number that's different each time the database is asked, so it shows whether it was. */
const draw = { sql: 'SELECT random()::text AS draw', config: { version: 1, type: 'table' } };

/** What the dashboard's chart shows, once it has loaded. */
async function drawn(page: Page) {
  const cell = page.getByRole('region', { name: 'Draw' }).getByRole('cell', { name: /^0\.|^\d.*e-/ });
  await expect(cell).toBeVisible();
  return cell.innerText();
}

test('everyone who opens a dashboard sees the same results, until someone refreshes it', async ({ page, request, viewerPage, data }) => {
  const { id } = await data.dashboard('Sales', { Draw: draw });
  const { user } = await call<{ user: { id: string } }>(viewerPage.request, 'SessionService/GetCurrentUser');
  await call(request, 'DashboardService/SetDashboardGrants', {
    dashboardId: id,
    grants: [{ principal: { userId: user.id }, level: 'FOLDER_ACCESS_VIEWER' }],
  });
  await page.goto(`/dashboards/${id}`);
  const first = await drawn(page);
  await expect(page.getByText('Results from just now')).toBeVisible();
  await page.reload();
  expect(await drawn(page)).toBe(first);
  await viewerPage.goto(`/dashboards/${id}`);
  expect(await drawn(viewerPage)).toBe(first);
  // A viewer can refresh it, but its settings aren't theirs to change.
  await expect(viewerPage.getByRole('button', { name: 'Settings', exact: true })).toBeHidden();

  await viewerPage.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => drawn(viewerPage)).not.toBe(first);
  const second = await drawn(viewerPage);
  await page.reload();
  expect(await drawn(page)).toBe(second);
});

test('a dashboard that doesn’t keep results asks the database every time it opens', async ({ page, data }) => {
  const { id } = await data.dashboard('Sales', { Draw: draw });
  await page.goto(`/dashboards/${id}`);
  let last = await drawn(page);

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Dashboard settings' });
  await dialog.getByRole('radio', { name: 'Don’t keep them' }).check();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  for (let i = 0; i < 2; i++) {
    await page.reload();
    const now = await drawn(page);
    expect(now).not.toBe(last);
    last = now;
  }

  // With a time of its own, it keeps them again.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await dialog.getByRole('radio', { name: 'For a time of its own' }).check();
  await dialog.getByRole('textbox', { name: 'How long to keep results' }).fill('2');
  await dialog.getByRole('combobox', { name: 'Minutes or hours' }).selectOption('hours');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  const kept = await drawn(page);
  await page.reload();
  expect(await drawn(page)).toBe(kept);
});

test('an admin sets how long dashboards keep results', async ({ page, data }) => {
  const { id } = await data.dashboard('Sales', { Draw: draw });
  try {
    await page.goto('/settings/general');
    // Long enough that no other test's dashboards notice.
    await page.getByRole('textbox', { name: 'How long to keep results' }).fill('3');
    await page.getByRole('combobox', { name: 'Minutes or hours' }).selectOption('hours');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();

    await page.goto(`/dashboards/${id}`);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'As Glint does, 3 hours' })).toBeChecked();
  } finally {
    await call(page.request, 'SettingsService/UpdateGeneral', {
      general: { topLevelFolders: 'TOP_LEVEL_FOLDERS_EDITORS', dashboardCacheMinutes: 15 },
    });
  }
});

test('someone who loses access to a dashboard can’t get its kept results', async ({ request, viewerPage, data }) => {
  const { id: dashboardId } = await data.dashboard('Sales', { Draw: draw });
  const { dashboard } = await call<{ dashboard: { charts: { id: string }[] } }>(request, 'DashboardService/GetDashboard', {
    id: dashboardId,
  });
  const { user } = await call<{ user: { id: string } }>(viewerPage.request, 'SessionService/GetCurrentUser');
  const share = (grants: object[]) => call(request, 'DashboardService/SetDashboardGrants', { dashboardId, grants });
  const run = (as: typeof request) =>
    call<{ result: { rows: unknown[] } }>(as, 'DashboardService/RunDashboardChart', {
      dashboardId,
      chartId: dashboard.charts[0]!.id,
    });

  const kept = await run(request);
  await share([{ principal: { userId: user.id }, level: 'FOLDER_ACCESS_VIEWER' }]);
  expect((await run(viewerPage.request)).result.rows).toEqual(kept.result.rows);
  await share([]);
  await expect(run(viewerPage.request)).rejects.toThrow('failed with 404');
  // It's still kept for those who can.
  expect((await run(request)).result.rows).toEqual(kept.result.rows);
});
