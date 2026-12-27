import type { Locator, Page } from '@playwright/test';

import { mongoConnection } from '../support/mongodb.ts';
import { clickSwitch } from '../support/switches.ts';
import { expect, madeUpWord, test } from '../support/test.ts';

/** Types into a field with suggestions, and takes the one that's exactly it. */
async function suggest(page: Page, field: Locator, value: string) {
  await field.fill(value);
  await page.getByRole('option', { name: value, exact: true }).click();
}

async function choose(page: Page, select: Locator, option: string) {
  await select.click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

// The sample's 50 orders are from 7 customers, on days from January to December 2026.
test('a MongoDB chart is built from steps with its query hidden, checked step by step, and filtered once saved', async ({
  page,
  request,
}) => {
  await page.goto(`/query/${await mongoConnection(request)}`);
  const query = page.getByRole('textbox', { name: 'Query', exact: true });
  await query.fill('{"collection": "orders", "pipeline": []}');
  const addStep = page.getByRole('button', { name: '+ Step' });
  const step = (label: string) => page.getByRole('button', { name: label, exact: true });
  const showQuery = page.getByRole('button', { name: 'query editor' });

  // A query is one step until steps are switched on.
  const multiStep = page.getByRole('switch', { name: /^Multi-step aggregates/ });
  await expect(multiStep).not.toBeChecked();
  await expect(addStep).toHaveCount(0);
  // On what's drawn, which covers the input, as clickSwitch does. Its name goes on to describe it.
  await page.locator('label').filter({ has: multiStep }).click();
  await expect(addStep).toBeVisible();
  await showQuery.click();
  await expect(showQuery).toHaveAttribute('aria-expanded', 'false');

  // Orders since March.
  await addStep.click();
  await page.getByRole('menuitem', { name: 'Match', exact: true }).click();
  let form = page.getByRole('form', { name: 'Match step' });
  await suggest(page, form.getByRole('combobox', { name: 'Field 1', exact: true }), 'placed_at');
  await expect(form.getByRole('combobox', { name: 'How to compare field 1', exact: true })).toHaveValue('since');
  await form.getByRole('textbox', { name: 'Value 1', exact: true }).fill('2026-03-01');
  await form.getByRole('button', { name: 'Add step' }).click();
  await expect(step('Step 1: Match: placed_at')).toBeVisible();

  // Each customer's total in each month.
  await addStep.click();
  await page.getByRole('menuitem', { name: 'Group', exact: true }).click();
  form = page.getByRole('form', { name: 'Group step' });
  await form.getByRole('button', { name: 'Add a field to group by' }).click();
  await suggest(page, form.getByRole('combobox', { name: 'Group by field 1', exact: true }), 'customer.name');
  await form.getByRole('button', { name: 'Add a field to group by' }).click();
  await suggest(page, form.getByRole('combobox', { name: 'Group by field 2', exact: true }), 'placed_at');
  await choose(page, form.getByRole('combobox', { name: 'Unit of field 2', exact: true }), 'By month');
  await choose(page, form.getByRole('combobox', { name: 'What to work out 1', exact: true }), 'Sum');
  await suggest(page, form.getByRole('combobox', { name: 'Of field 1', exact: true }), 'total');
  await form.getByRole('button', { name: 'Add step' }).click();
  await expect(step('Step 2: Group by customer.name and month of placed_at: sum of total')).toBeVisible();

  // Then the average of those totals in each month, from what the first Group gives.
  await addStep.click();
  await page.getByRole('menuitem', { name: 'Group', exact: true }).click();
  await form.getByRole('button', { name: 'Add a field to group by' }).click();
  await suggest(page, form.getByRole('combobox', { name: 'Group by field 1', exact: true }), '_id.month');
  await choose(page, form.getByRole('combobox', { name: 'What to work out 1', exact: true }), 'Average');
  await suggest(page, form.getByRole('combobox', { name: 'Of field 1', exact: true }), 'total');
  await form.getByRole('textbox', { name: 'Name 1', exact: true }).fill('average');
  await form.getByRole('button', { name: 'Add step' }).click();
  await expect(step('Step 3: Group by _id.month: average of total')).toBeVisible();

  await addStep.click();
  await page.getByRole('menuitem', { name: 'Sort', exact: true }).click();
  form = page.getByRole('form', { name: 'Sort step' });
  await suggest(page, form.getByRole('combobox', { name: 'Sort by field 1', exact: true }), '_id');
  await form.getByRole('button', { name: 'Add step' }).click();
  await expect(step('Step 4: Sort by _id')).toBeVisible();
  await expect(showQuery).toHaveAttribute('aria-expanded', 'false');

  // Nothing runs until Run. Then there's a row for each month from March.
  const months = page.getByRole('cell', { name: /^2026-\d\d-01T00:00:00Z$/ });
  await expect(page.getByRole('columnheader', { name: 'average' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByRole('columnheader', { name: 'average' })).toBeVisible();
  await expect(months).toHaveCount(10);
  await expect(months.first()).toHaveText('2026-03-01T00:00:00Z');

  // The results after the first Group are each customer's months, and run at once.
  await page.getByRole('button', { name: 'Actions for step 2' }).click();
  await page.getByRole('menuitem', { name: 'See the results after this step' }).click();
  await expect(page.getByText('After step 2 of 4')).toBeVisible();
  await expect(page.getByRole('columnheader', { name: '_id.name' })).toBeVisible();
  await page.getByRole('button', { name: 'Show all steps' }).click();
  await expect(page.getByText('After step 2 of 4')).toHaveCount(0);
  await expect(page.getByRole('columnheader', { name: 'average' })).toBeVisible();

  // A step removed comes back with one undo in the query.
  await page.getByRole('button', { name: 'Actions for step 4' }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await expect(step('Step 4: Sort by _id')).toHaveCount(0);
  await showQuery.click();
  await query.click();
  await query.press('ControlOrMeta+z');
  await expect(step('Step 4: Sort by _id')).toBeVisible();
  await expect(query).toContainText('{"$sort": {"_id": 1}}');

  // Clicking a step selects it in the query, and opens its form.
  await step('Step 1: Match: placed_at').click();
  await expect(page.getByRole('form', { name: 'Match step' }).getByRole('textbox', { name: 'Value 1', exact: true })).toHaveValue(
    '2026-03-01T00:00:00Z',
  );
  await page.getByRole('form', { name: 'Match step' }).getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save chart' });
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(`Average per customer ${madeUpWord()}`);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/charts\/[0-9a-f-]+$/);

  // The steps stay switched on, and the Match made with a form is a filter.
  await page.reload();
  await expect(step('Step 4: Sort by _id')).toBeVisible();
  await page.getByRole('tab', { name: 'Filters' }).click();
  await clickSwitch(page, 'Filter by placed_at in the $match of stage 1');
  await page.getByRole('group', { name: 'Chart filters' }).getByRole('button', { name: /^Placed at: / }).click();
  await page.getByRole('textbox', { name: 'Since', exact: true }).fill('2026-10-01');
  await page.getByRole('button', { name: 'Apply' }).click();
  // Saved, it opens on its chart, a line of each month's average.
  await expect(page.getByRole('img', { name: /line chart of average by _id/ })).toBeVisible();
  await page.getByText('Table', { exact: true }).click();
  await expect(months).toHaveCount(3);
  await expect(months.first()).toHaveText('2026-10-01T00:00:00Z');
});
