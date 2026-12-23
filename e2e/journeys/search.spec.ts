import type { Page } from '@playwright/test';

import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { admin, editor } from '../support/settings.ts';
import { barColor, expect, madeUpWord, samples, test } from '../support/test.ts';

/** Opens search from the header, and types. */
async function search(page: Page, query: string) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Search' });
  await dialog.getByRole('combobox', { name: 'Search' }).fill(query);
  return { dialog, results: dialog.getByRole('listbox', { name: 'Results' }).getByRole('option') };
}

/** The word with its third and fourth letters swapped. */
const misspell = (word: string) => word.slice(0, 2) + word[3] + word[2] + word.slice(4);

test('an exact name comes first, and Enter opens it', async ({ page, data }) => {
  const word = madeUpWord();
  await data.chart(misspell(word), samples.table);
  await data.chart(`${word} by region`, samples.bars);
  const { results } = await search(page, `${word} by region`);
  await expect(results.first()).toContainText(`${word} by region`);

  // The word alone also finds the name that's nearly the same, but after it.
  await page.getByRole('combobox', { name: 'Search' }).fill(word);
  await expect(results).toHaveCount(2);
  await expect(results.first()).toContainText(`${word} by region`);
  await expect(results.last()).toContainText(misspell(word));

  await page.keyboard.press('Enter');
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/ }), barColor);
});

test('a misspelled name is still found', async ({ page, data }) => {
  const word = madeUpWord();
  await data.chart(`${word} by region`, samples.bars);
  const { dialog, results } = await search(page, misspell(word));
  await expect(results).toHaveCount(1);
  await expect(results).toContainText(`${word} by region`);

  // Something else entirely isn't.
  await dialog.getByRole('combobox', { name: 'Search' }).fill('xqxqxqxqxq');
  await expect(dialog.getByText('Nothing found for “xqxqxqxqxq”.')).toBeVisible();
  await expect(results).toHaveCount(0);
});

test('Charts, Dashboards, and Folders each show only their own kind', async ({ page, data }) => {
  const word = madeUpWord();
  await data.chart(`${word} chart`, samples.bars);
  await data.dashboard(`${word} dashboard`, {});
  await data.subfolder(`${word} folder`);
  const { dialog, results } = await search(page, word);
  await expect(results).toHaveCount(3);

  const kinds = dialog.getByRole('group', { name: 'Kind' });
  for (const [kind, name] of [
    ['Charts', `${word} chart`],
    ['Dashboards', `${word} dashboard`],
    ['Folders', `${word} folder`],
  ] as const) {
    await kinds.getByText(kind, { exact: true }).click();
    await expect(results).toHaveCount(1);
    await expect(results).toContainText(name);
    // Choosing it again turns it off.
    await kinds.getByText(kind, { exact: true }).click();
    await expect(results).toHaveCount(3);
  }

  // They can be combined.
  await kinds.getByText('Charts', { exact: true }).click();
  await kinds.getByText('Folders', { exact: true }).click();
  await expect(results).toHaveCount(2);
  await expect(results.filter({ hasText: `${word} dashboard` })).toHaveCount(0);
});

test('the creator filter shows only what that person made', async ({ page, data, request, editorRequest }) => {
  const word = madeUpWord();
  const { user } = await call<{ user: { id: string } }>(editorRequest, 'SessionService/GetCurrentUser');
  // Setting grants replaces them all, so Ada's own stays in the list.
  const { grants } = await call<{ grants: object[] }>(request, 'FolderService/GetFolderGrants', {
    folderId: data.folder.id,
  });
  await call(request, 'FolderService/SetFolderGrants', {
    folderId: data.folder.id,
    grants: [...grants, { principal: { userId: user.id }, level: 'FOLDER_ACCESS_EDITOR' }],
  });
  await data.dashboard(`${word} from Ada`, {});
  await call(editorRequest, 'DashboardService/CreateDashboard', {
    folderId: data.folder.id,
    input: { name: `${word} from Ben` },
  });

  const { dialog, results } = await search(page, word);
  await expect(results).toHaveCount(2);
  const creator = dialog.getByRole('combobox', { name: 'Created by' });

  await creator.click();
  await page.getByRole('option', { name: editor.name, exact: true }).click();
  await expect(results).toHaveCount(1);
  await expect(results).toContainText(`${word} from Ben`);
  await expect(results).toContainText(editor.name);

  // The person searching is listed as "Me".
  await creator.click();
  await page.getByRole('option', { name: 'Me', exact: true }).click();
  await expect(results).toHaveCount(1);
  await expect(results).toContainText(`${word} from Ada`);
  await expect(results).toContainText(admin.name);
});
