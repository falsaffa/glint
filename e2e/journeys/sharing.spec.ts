import type { Page } from '@playwright/test';

import { expectDrawn } from '../support/chart.ts';
import { viewer } from '../support/settings.ts';
import { barColor, expect, lineColor, madeUpWord, samples, test } from '../support/test.ts';

/**
 * Keeps the text of everything the API sends a page, until it's read. Each reply
 * is kept before the page gets it, since a browser discards those of a page it left.
 */
async function record(page: Page) {
  const received: string[] = [];
  await page.route('**/glint.v1.*/**', async (route) => {
    const response = await route.fetch();
    received.push(await response.text());
    await route.fulfill({ response });
  });
  return async () => {
    await page.unrouteAll({ behavior: 'wait' });
    return received.join('\n');
  };
}

test('a Viewer opens a shared chart, and never receives its SQL', async ({ page, data, viewerPage }) => {
  // A comment in the SQL, to look for in what the server sends.
  const secret = madeUpWord();
  const sample = { ...samples.bars, sql: `${samples.bars.sql} /* ${secret} */` };
  const chart = await data.chart('Sales by region', sample);
  const dashboard = await data.dashboard('Sales', { 'By region': sample });

  const sentToAdmin = await record(page);
  await page.goto(`/charts/${chart.id}`);
  const drawn = { name: /bar chart of total by region/ };
  await expectDrawn(page.getByRole('img', drawn), barColor);
  // The admin can edit it, so the SQL is there to be found.
  expect(await sentToAdmin()).toContain(secret);

  await page.goto(`/browse/${data.folder.id}`);
  await page.getByRole('button', { name: 'Share…' }).click();
  const sharing = page.getByRole('dialog', { name: `Share ${data.folder.name}` });
  await sharing.getByRole('combobox', { name: 'Add people or groups' }).fill('vera');
  await page.getByRole('option', { name: viewer.name }).click();
  await sharing.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(sharing.getByRole('combobox', { name: `Access for ${viewer.name}` })).toHaveValue('Viewer');
  await sharing.getByRole('button', { name: 'Save' }).click();
  await expect(sharing).toBeHidden();

  const sentToViewer = await record(viewerPage);
  await viewerPage.goto(`/charts/${chart.id}`);
  await expectDrawn(viewerPage.getByRole('img', drawn), barColor);
  await expect(viewerPage.getByText('You can view this chart and change its filters.')).toBeVisible();
  await expect(viewerPage.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await viewerPage.goto(`/dashboards/${dashboard.id}`);
  await expectDrawn(viewerPage.getByRole('region', { name: 'By region' }).getByRole('img'), barColor);
  const received = await sentToViewer();
  expect(received).toContain('Sales by region');
  expect(received).not.toContain(secret);
});

test('someone without access is refused, and learns nothing about it', async ({ data, viewerPage, problems }) => {
  const secret = madeUpWord();
  const chart = await data.chart(secret, samples.bars);
  const dashboard = await data.dashboard(secret, { 'By region': samples.bars });

  const sent = await record(viewerPage);
  await viewerPage.goto(`/charts/${chart.id}`);
  await expect(viewerPage.getByText('The chart didn’t open')).toBeVisible();
  problems.expect(/error response: 40[34] .*\/GetChart$/);
  await viewerPage.goto(`/dashboards/${dashboard.id}`);
  await expect(viewerPage.getByText('This dashboard can’t be opened')).toBeVisible();
  problems.expect(/error response: 40[34] .*\/GetDashboard$/);
  expect(await sent()).not.toContain(secret);
});

/** Shares what's open on the admin's page with the viewer, on its own. */
async function shareOnItsOwn(page: Page, name: string, message: string) {
  await page.getByRole('button', { name: 'Share…' }).click();
  const sharing = page.getByRole('dialog', { name: `Share ${name}` });
  await sharing.getByRole('combobox', { name: 'Add people or groups' }).fill('vera');
  await page.getByRole('option', { name: viewer.name }).click();
  await sharing.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(sharing.getByRole('combobox', { name: `Access for ${viewer.name}` })).toHaveValue('Viewer');
  await sharing.getByRole('button', { name: 'Save' }).click();
  await expect(sharing).toBeHidden();
  await expect(page.getByText(message)).toBeVisible();
}

test('a chart shared on its own opens from Shared with me, and never shows its folder', async ({ page, data, viewerPage }) => {
  const name = madeUpWord();
  const secret = madeUpWord();
  const chart = await data.chart(name, { ...samples.bars, sql: `${samples.bars.sql} /* ${secret} */` });
  await page.goto(`/charts/${chart.id}`);
  await shareOnItsOwn(page, name, 'Chart shared');

  const sent = await record(viewerPage);
  await viewerPage.goto('/browse');
  await viewerPage.getByRole('link', { name: 'Shared with me' }).click();
  await viewerPage.getByRole('table', { name: 'Shared with me' }).getByRole('link', { name }).click();
  await expectDrawn(viewerPage.getByRole('img', { name: /bar chart of total by region/ }), barColor);
  await viewerPage.getByRole('link', { name: 'Back to Shared with me' }).click();
  await expect(viewerPage.getByRole('heading', { name: 'Shared with me' })).toBeVisible();

  const received = await sent();
  expect(received).toContain(name);
  expect(received).not.toContain(secret);
  expect(received).not.toContain(data.folder.name);
  expect(received).not.toContain(data.folder.id);
});

test('a dashboard shared on its own runs its charts, until sharing ends', async ({ page, data, viewerPage, problems }) => {
  const name = madeUpWord();
  const beside = madeUpWord();
  const dashboard = await data.dashboard(name, { 'By region': samples.bars, 'By month': samples.line });
  const other = await data.dashboard(beside, { 'By region': samples.bars });
  await page.goto(`/dashboards/${dashboard.id}`);
  await shareOnItsOwn(page, name, 'Dashboard shared');

  const sent = await record(viewerPage);
  await viewerPage.goto('/browse/shared');
  const shared = viewerPage.getByRole('table', { name: 'Shared with me' });
  await shared.getByRole('link', { name }).click();
  await expectDrawn(viewerPage.getByRole('region', { name: 'By region' }).getByRole('img'), barColor);
  await expectDrawn(viewerPage.getByRole('region', { name: 'By month' }).getByRole('img'), lineColor);
  await expect(viewerPage.getByRole('button', { name: 'Edit', exact: true })).toBeDisabled();
  // What's beside it in the folder isn't shared.
  await viewerPage.goto(`/dashboards/${other.id}`);
  await expect(viewerPage.getByText('This dashboard can’t be opened')).toBeVisible();
  problems.expect(/error response: 40[34] .*\/GetDashboard$/);

  await page.getByRole('button', { name: 'Share…' }).click();
  const sharing = page.getByRole('dialog', { name: `Share ${name}` });
  await sharing.getByRole('button', { name: `Remove ${viewer.name}` }).click();
  await sharing.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Sharing changed')).toBeVisible();

  await viewerPage.goto(`/dashboards/${dashboard.id}`);
  await expect(viewerPage.getByText('This dashboard can’t be opened')).toBeVisible();
  problems.expect(/error response: 40[34] .*\/GetDashboard$/);
  await viewerPage.goto('/browse/shared');
  await expect(viewerPage.getByRole('heading', { name: 'Shared with me' })).toBeVisible();
  await expect(viewerPage.getByLabel(/^Loading/)).toHaveCount(0);
  await expect(viewerPage.getByRole('link', { name })).toHaveCount(0);

  const received = await sent();
  expect(received).not.toContain(data.folder.name);
  expect(received).not.toContain(beside);
});
