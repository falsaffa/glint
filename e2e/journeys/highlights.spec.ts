import type { Locator, Page } from '@playwright/test';

import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { expect, lineColor, madeUpWord, test } from '../support/test.ts';

/** A year of monthly orders, from 1,000 in January 2026 to 1,550 in December. */
const monthly = {
  sql: `SELECT ('2026-01-01'::date + make_interval(months => n))::date AS month, 1000 + 50 * n AS orders
FROM generate_series(0, 11) AS n
ORDER BY n`,
  config: {
    version: 1,
    type: 'series',
    x: { column: 'month' },
    series: [{ type: 'line', column: 'orders', color: lineColor, line: { width: 6 } }],
  },
};

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Where each month is across the chart. The plot starts after the Y axis's
 * labels and ends a little before the chart's right edge. Each place is checked
 * by pointing at it, which shows its month in the tooltip.
 */
function placesOn(chart: Locator, box: { x: number; y: number; width: number; height: number }) {
  const [left, right] = [box.x + 52, box.x + box.width - 28];
  const x = (month: number) => left + ((right - left) * month) / 11;
  const point = async (month: number, height = 0.5) => {
    await chart.page().mouse.move(x(month), box.y + box.height * height);
    await expect(chart.getByText(new RegExp(`^${months[month]} 2026$`))).toBeVisible();
  };
  return { x, point };
}

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 10 });
  await page.mouse.up();
}

test('an editor marks a stretch and a target zone on a chart, which show wherever it does', async ({ page, data }) => {
  const word = madeUpWord();
  const chart = await data.chart('Monthly orders', monthly);
  const dashboard = await data.dashboard('Orders', {});
  const drawn = page.getByRole('img', { name: /line chart of orders by month/ });
  const highlighted = { name: new RegExp(`line chart of orders by month.* It highlights Spring ${word} and Target\\.$`) };

  await page.goto(`/charts/${chart.id}`);
  await expectDrawn(drawn, lineColor);
  const box = (await drawn.boundingBox())!;
  const places = placesOn(drawn, box);
  await places.point(8);
  await places.point(9);

  // Dragging sideways across September and October marks them.
  await page.getByRole('button', { name: 'Highlight', exact: true }).click();
  await drag(page, [places.x(8), box.y + box.height * 0.5], [places.x(9), box.y + box.height * 0.55]);
  let marked = page.getByRole('dialog', { name: 'New highlight' });
  await expect(marked.getByRole('radio', { name: 'Along X, a stretch' })).toBeChecked();
  await expect(marked.getByLabel('From', { exact: true })).toHaveValue('2026-09-01');
  await expect(marked.getByLabel('To', { exact: true })).toHaveValue('2026-10-01');
  await expect(marked.getByLabel('Label', { exact: true })).toBeFocused();
  await page.keyboard.type(`Spring ${word}`);
  await marked.getByLabel('Note', { exact: true }).fill('20% off everything, emailed to the whole list.');
  await marked.getByRole('button', { name: 'Add' }).click();
  await expect(marked).toBeHidden();
  await expect(page.getByRole('img', { name: new RegExp(`It highlights Spring ${word}\\.$`) })).toBeVisible();

  // Dragging up the chart marks a zone, which can be set to exact values.
  await page.getByRole('button', { name: 'Highlight', exact: true }).click();
  await drag(page, [places.x(3), box.y + box.height * 0.7], [places.x(3) + 5, box.y + box.height * 0.3]);
  marked = page.getByRole('dialog', { name: 'New highlight' });
  await expect(marked.getByRole('radio', { name: 'Along Y, a zone' })).toBeChecked();
  await page.keyboard.type('Target');
  await marked.getByLabel('From', { exact: true }).fill('1200');
  await marked.getByLabel('To', { exact: true }).fill('1400');
  await marked.getByRole('button', { name: 'Add' }).click();
  await expect(marked).toBeHidden();
  await expect(page.getByRole('img', highlighted)).toBeVisible();

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
  await page.reload();
  await expectDrawn(page.getByRole('img', highlighted), lineColor);

  // Pointing at the stretch shows its note, and a value in the zone has the zone's label.
  // The tooltip is inside the chart.
  const note = drawn.getByText('20% off everything, emailed to the whole list.');
  await places.point(9);
  await expect(note).toBeVisible();
  await places.point(5);
  await expect(drawn.getByText('· Target', { exact: true })).toBeVisible();
  await expect(note).toBeHidden();

  // Clicking a highlight changes it.
  await page.mouse.click(places.x(9), box.y + box.height * 0.15);
  const opened = page.getByRole('dialog', { name: 'Highlight' });
  await expect(opened.getByLabel('Label', { exact: true })).toHaveValue(`Spring ${word}`);
  await expect(opened.getByRole('button', { name: 'Remove' })).toBeVisible();
  await opened.getByRole('button', { name: 'Cancel' }).click();
  await expect(opened).toBeHidden();

  await page.goto(`/dashboards/${dashboard.id}`);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await chooseFromMenu(page.getByRole('button', { name: 'Add', exact: true }), 'Copy a saved chart…');
  const dialog = page.getByRole('dialog', { name: 'Copy a saved chart' });
  await dialog.getByText(data.folder.name).click();
  await dialog.getByRole('button', { name: 'Monthly orders' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await page.reload();
  await expectDrawn(page.getByRole('region', { name: 'Monthly orders' }).getByRole('img', highlighted), lineColor);

  // Search finds the chart by the highlight's label.
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const search = page.getByRole('dialog', { name: 'Search' });
  await search.getByRole('combobox', { name: 'Search' }).fill(word);
  const results = search.getByRole('listbox', { name: 'Results' }).getByRole('option');
  await expect(results).toHaveCount(1);
  await expect(results).toContainText('Monthly orders');
  await expect(results).toContainText(`Spring ${word}`);
});

test('someone who can only view a chart sees its highlights, but can’t mark or change them', async ({ request, data, viewerPage }) => {
  const chart = await data.chart('Monthly orders', {
    ...monthly,
    config: { ...monthly.config, highlights: [{ from: '2026-09-01', to: '2026-10-01', label: 'Promotion' }] },
  } as typeof monthly);
  const { user } = await call<{ user: { id: string } }>(viewerPage.request, 'SessionService/GetCurrentUser');
  await call(request, 'ChartService/SetChartGrants', {
    chartId: chart.id,
    grants: [{ principal: { userId: user.id }, level: 'FOLDER_ACCESS_VIEWER' }],
  });
  await viewerPage.goto(`/charts/${chart.id}`);
  const drawn = viewerPage.getByRole('img', { name: /It highlights Promotion\.$/ });
  await expectDrawn(drawn, lineColor);
  await expect(viewerPage.getByRole('button', { name: 'Highlight', exact: true })).toHaveCount(0);
  const box = (await drawn.boundingBox())!;
  await viewerPage.mouse.click(placesOn(drawn, box).x(9), box.y + box.height * 0.15);
  await expect(viewerPage.getByRole('dialog')).toHaveCount(0);
});
