import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { editorSession } from '../support/settings.ts';
import { barColor, expect, samples, test } from '../support/test.ts';

test('a chart is moved into a new folder, found there, and opened', async ({ page, data }) => {
  await data.chart('Sales by region', samples.bars);
  await page.goto(`/browse/${data.folder.id}`);
  await expect(page.getByRole('link', { name: 'Sales by region' })).toBeVisible();

  await page.getByRole('button', { name: 'New folder', exact: true }).click();
  const creating = page.getByRole('dialog', { name: 'New folder' });
  // 1Password would offer someone's own name.
  await expect(creating.getByRole('textbox', { name: 'Name' })).toHaveAttribute('data-1p-ignore');
  await creating.getByRole('textbox', { name: 'Name' }).fill('Reports');
  await creating.getByRole('button', { name: 'Create folder' }).click();
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();
  await expect(page.getByText('This folder is empty.')).toBeVisible();

  await page.goto(`/browse/${data.folder.id}`);
  const row = page.getByRole('row').filter({ hasText: 'Sales by region' });
  await chooseFromMenu(row.getByRole('button', { name: 'Actions for Sales by region' }), 'Move…');
  const moving = page.getByRole('dialog', { name: 'Move Sales by region' });
  await moving.getByRole('button', { name: 'Reports' }).click();
  await moving.getByRole('button', { name: 'Move here' }).click();
  await expect(moving).toBeHidden();
  await expect(row).toHaveCount(0);

  await page.getByRole('table').getByRole('link', { name: 'Reports' }).click();
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();
  await page.getByRole('table').getByRole('link', { name: 'Sales by region' }).click();
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/ }), barColor);
});

test('an outline shows while a folder loads, and nothing moves when it arrives', async ({ page, data }) => {
  await data.chart('Sales by region', samples.bars);
  const hold = async (method: string) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/glint.v1.${method}`, async (route) => {
      await held;
      await route.continue();
    });
    return release;
  };
  const sendFolders = await hold('FolderService/ListFolders');
  const sendCharts = await hold('ChartService/ListCharts');
  await page.goto(`/browse/${data.folder.id}`);

  // Rows of the outline are hidden from screen readers, so they're found by their tags.
  const firstRow = page.locator('main tbody tr').first();
  const organization = page.locator('main').getByText('Organization', { exact: true });
  // Not widths: the line beside Organization makes room for its + button.
  const place = async (item: typeof firstRow) => {
    const { x, y, height } = (await item.boundingBox())!;
    return { x, y, height };
  };
  const places = async () => ({ row: await place(firstRow), organization: await place(organization) });
  await expect(page.getByRole('status', { name: 'Loading folders' })).toBeAttached();
  await expect(firstRow).toHaveCSS('opacity', '1');
  const outlined = await places();

  sendFolders();
  await expect(page.getByRole('heading', { name: data.folder.name })).toBeVisible();
  await expect(page.getByRole('status', { name: 'Loading charts' })).toBeAttached();
  expect(await places()).toEqual(outlined);

  sendCharts();
  await expect(page.getByRole('table').getByRole('link', { name: 'Sales by region' })).toBeVisible();
  expect(await places()).toEqual(outlined);
});

for (const [where, button] of [
  ['the folder', 'New in this folder'],
  ['the header', 'New'],
] as const) {
  test(`what’s made from New in ${where} goes in the folder that’s open`, async ({ page, data }) => {
    await page.goto(`/browse/${data.folder.id}`);
    await expect(page.getByRole('heading', { name: data.folder.name })).toBeVisible();
    const create = page.getByRole('button', { name: button, exact: true });
    await chooseFromMenu(create, 'Dashboard');
    const making = page.getByRole('dialog', { name: 'New dashboard' });
    await expect(making.getByRole('button', { name: `Location: Organization › ${data.folder.name}` })).toBeVisible();
    await making.getByRole('button', { name: 'Cancel' }).click();
    await expect(making).toBeHidden();

    // A chart is given its folder when it's saved.
    await chooseFromMenu(create, 'Chart');
    await expect(page).toHaveURL(/\/query$/);
    await page.getByRole('textbox', { name: 'SQL' }).fill(samples.bars.sql);
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const saving = page.getByRole('dialog', { name: 'Save chart' });
    await expect(saving.getByRole('button', { name: `Folder: Organization › ${data.folder.name}` })).toBeVisible();
    await saving.getByRole('textbox', { name: 'Name' }).fill('Sales by region');
    await saving.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('link', { name: `Back to ${data.folder.name}` }).click();
    await expect(page.getByRole('table').getByRole('link', { name: 'Sales by region' })).toBeVisible();
  });
}

test('in a folder that can only be viewed, New is off and says why', async ({ data, request, editorRequest, browser, problems }) => {
  const { user } = await call<{ user: { id: string } }>(editorRequest, 'SessionService/GetCurrentUser');
  const { grants } = await call<{ grants: object[] }>(request, 'FolderService/GetFolderGrants', {
    folderId: data.folder.id,
  });
  await call(request, 'FolderService/SetFolderGrants', {
    folderId: data.folder.id,
    grants: [...grants, { principal: { userId: user.id }, level: 'FOLDER_ACCESS_VIEWER' }],
  });
  const context = await browser.newContext({ storageState: editorSession });
  problems.watch(context);
  const page = await context.newPage();
  await page.goto(`/browse/${data.folder.id}`);
  await expect(page.getByText('You can view what’s in this folder.')).toBeVisible();
  for (const name of ['New', 'New folder', 'New in this folder']) {
    const button = page.getByRole('button', { name, exact: true });
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    await button.hover();
    await expect(page.getByRole('tooltip')).toHaveText('You don’t have access to create anything in this folder.');
    await page.mouse.move(0, 0);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
  }

  await page.getByRole('navigation', { name: 'Folders' }).getByRole('link', { name: 'My Folder' }).click();
  await expect(page.getByRole('button', { name: 'New', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
  await context.close();
});
