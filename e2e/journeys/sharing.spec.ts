import type { Page } from '@playwright/test';

import { expectDrawn } from '../support/chart.ts';
import { viewer } from '../support/settings.ts';
import { barColor, expect, madeUpWord, samples, test } from '../support/test.ts';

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
