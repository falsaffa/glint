import type { Locator, Page } from '@playwright/test';

import { expectDrawn } from '../support/chart.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { barColor, expect, madeUpWord, samples, test } from '../support/test.ts';

async function edit(page: Page) {
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
}

async function save(page: Page) {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) {
    throw new Error('It has no place on the page.');
  }
  return box;
}

/** Drags one of an item's handles by this many pixels. A text's handles only show while the mouse is over it. */
async function drag(page: Page, item: Locator, name: string, x: number, y: number) {
  await item.hover();
  const handle = item.getByRole('button', { name, exact: true });
  await handle.hover();
  const from = await boxOf(handle);
  const [startX, startY] = [from.x + from.width / 2, from.y + from.height / 2];
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + x, startY + y, { steps: 10 });
  await page.mouse.up();
}

test('text is added to a dashboard, written in Markdown, and saved', async ({ page, data }) => {
  const dashboard = await data.dashboard('Sales', { 'By region': samples.bars });
  await page.goto(`/dashboards/${dashboard.id}`);
  await edit(page);
  await chooseFromMenu(page.getByRole('button', { name: 'Add', exact: true }), 'Text');
  // It's ready to type in at once.
  await expect(page.getByRole('textbox', { name: /^Markdown of/ })).toBeFocused();
  await page.keyboard.type('# How to read this\n\nSales are **before** tax.');
  await page.keyboard.press('Escape');
  const text = page.getByRole('group', { name: 'How to read this' });
  await expect(text.getByRole('heading', { name: 'How to read this' })).toBeVisible();
  await save(page);

  await page.reload();
  await expect(text.getByRole('heading', { name: 'How to read this' })).toBeVisible();
  await expect(text.getByText('before', { exact: true })).toHaveCSS('font-weight', /^[67]00$/);
  await expect(text).toContainText('Sales are before tax.');
  await expectDrawn(page.getByRole('region', { name: 'By region' }).getByRole('img'), barColor);
});

test('text is added where the grid is clicked', async ({ page, data }) => {
  // One chart fills the left half, so the right half is empty.
  const dashboard = await data.dashboard('Sales', { 'By region': samples.bars });
  await page.goto(`/dashboards/${dashboard.id}`);
  await edit(page);
  const chart = await boxOf(page.getByRole('region', { name: 'By region' }));
  await page.mouse.move(chart.x + chart.width * 1.25, chart.y + 10);
  await chooseFromMenu(page.getByRole('button', { name: 'Add here' }), 'Text');
  await expect(page.getByRole('textbox', { name: /^Markdown of/ })).toBeFocused();
  await page.keyboard.type('Beside the chart');
  await page.keyboard.press('Escape');
  await save(page);

  await page.reload();
  // Nothing else is above the chart, so it hasn't moved if the text is level with it.
  const text = await boxOf(page.getByRole('group', { name: 'Beside the chart' }));
  const after = await boxOf(page.getByRole('region', { name: 'By region' }));
  expect([after.x, after.width, after.height]).toEqual([chart.x, chart.width, chart.height]);
  expect(text.x).toBeGreaterThan(after.x + after.width);
  expect(Math.abs(text.y - after.y)).toBeLessThan(2);
});

test('charts and text keep the places they’re dragged and resized to', async ({ page, data }) => {
  const dashboard = await data.dashboard('Sales', { 'By region': samples.bars }, ['Notes']);
  // Tall enough that the page doesn't scroll, as it does when something is dragged near its edge.
  await page.setViewportSize({ width: 1280, height: 1200 });
  await page.goto(`/dashboards/${dashboard.id}`);
  const chart = page.getByRole('region', { name: 'By region' });
  const text = page.getByRole('group', { name: 'Notes' });
  await expectDrawn(chart.getByRole('img'), barColor);
  await edit(page);

  const chartBefore = await boxOf(chart);
  await drag(page, chart, 'Resize By region', -chartBefore.width / 2, 0);
  await expect.poll(async () => (await boxOf(chart)).width).toBeLessThan(chartBefore.width * 0.6);

  const textBefore = await boxOf(text);
  await drag(page, text, 'Resize Notes', -textBefore.width / 2, 0);
  await expect.poll(async () => (await boxOf(text)).width).toBeLessThan(textBefore.width * 0.6);
  // To the top right, beside the chart that's narrower now.
  await drag(page, text, 'Move Notes', textBefore.width / 2, chartBefore.y - textBefore.y);
  await expect.poll(async () => Math.abs((await boxOf(text)).y - chartBefore.y)).toBeLessThan(2);

  // Measured from the chart, since the page has another row of buttons while editing.
  const places = async () => {
    const [a, b] = [await boxOf(chart), await boxOf(text)];
    return [a.x, a.width, a.height, b.x - a.x, b.y - a.y, b.width, b.height].map(Math.round);
  };
  const dropped = await places();
  await save(page);
  await page.reload();
  await expectDrawn(chart.getByRole('img'), barColor);
  expect(await places()).toEqual(dropped);
});

test('search finds a dashboard by its text', async ({ page, data }) => {
  const word = madeUpWord();
  const dashboard = await data.dashboard('Sales', {}, [`## Notes\n\nAbout **${word}** and more`]);
  await page.goto('/');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('combobox', { name: 'Search' }).fill(word);
  const results = page.getByRole('listbox', { name: 'Results' }).getByRole('option');
  await expect(results).toHaveCount(1);
  await expect(results.first()).toContainText(`About ${word} and more`);
  await results.first().click();
  await expect(page).toHaveURL(new RegExp(`/dashboards/${dashboard.id}`));
  await expect(page.getByRole('group', { name: 'Notes' })).toContainText(word);
});
