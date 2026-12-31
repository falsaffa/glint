import { spawn } from 'node:child_process';

import type { APIRequestContext, Page } from '@playwright/test';

import { connectAIApp } from '../support/aiApp.ts';
import { call } from '../support/api.ts';
import { dragFilesOver, dropFiles, gif, heic, loaded, pasteFiles, png, svg, type TestFile } from '../support/images.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { glintBinary, glintEnvironment, glintURL, imageBucket, otherGlintPorts, viewer } from '../support/settings.ts';
import { expect, madeUpWord, test, type Data } from '../support/test.ts';

// How images travel is one setting for the whole of Glint, so these run one at a time, in a project of their own.

/** Requests the page makes to the bucket, which only images that travel directly do. */
const toTheBucket = new RegExp(`request to another address: ${imageBucket.endpoint}/`);

const travel = (request: APIRequestContext, how: 'directly' | 'through Glint') =>
  call(request, 'SettingsService/UpdateImageSettings', { throughGlint: how === 'through Glint' });

async function makeDocument(request: APIRequestContext, data: Data, name: string, blocks: object[] = []) {
  const { document } = await call<{ document: { id: string } }>(request, 'DocumentService/CreateDocument', {
    folderId: data.folder.id,
    input: { name, blocks },
  });
  return { id: document.id, name };
}

interface SavedImage {
  id: string;
  description: string;
  caption?: string;
  width: number;
  height: number;
}

/** The images of a document's rows, as the server has them, row by row. */
async function imagesOf(request: APIRequestContext, id: string) {
  const { document } = await call<{
    document: { version: string; blocks: { row?: { wide?: boolean; figures: { image?: SavedImage }[] } }[] };
  }>(request, 'DocumentService/GetDocument', { id });
  return document.blocks.flatMap((b) => (b.row ? [b.row.figures.map((f) => f.image!)] : []));
}

/** Uploads an image through Glint, as the website does when images travel through it. */
async function upload(request: APIRequestContext, documentId: string, file: TestFile) {
  const query = new URLSearchParams({ document: documentId, name: file.name });
  const response = await request.post(`${glintURL}/images?${query}`, { data: file.buffer });
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { image: SavedImage }).image;
}

const imageRow = (...images: { id: string; description: string }[]) => ({
  row: { height: 360, split: 6, figures: images.map((image) => ({ image })) },
});

async function edit(page: Page) {
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toBeVisible();
}

async function save(page: Page) {
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveCount(0);
}

/** Picks files with the toolbar's Insert › Image…, as from the computer's own file picker. */
async function pick(page: Page, ...files: TestFile[]) {
  const chooser = page.waitForEvent('filechooser');
  await chooseFromMenu(page.locator('.glint-editor-bar').getByRole('button', { name: 'Insert' }), 'Image…');
  await (await chooser).setFiles(files);
}

test('images are dropped, pasted, or picked into a document, described, and read as saved', async ({
  page,
  data,
  request,
}) => {
  await travel(request, 'through Glint');
  const document = await makeDocument(request, data, 'Pictures', [{ text: { markdown: 'Start' } }]);
  await page.goto(`/documents/${document.id}`);
  await edit(page);
  const editor = page.getByRole('textbox', { name: 'Document text' });

  // Dropped, it's described by its file's name to start with, which says to write a better one.
  await dropFiles(editor, png('store-map.png', 400, 300));
  const map = page.getByRole('img', { name: 'store-map' });
  await expect(map).toBeVisible();
  await expect.poll(() => loaded(map)).toBe(true);
  const marker = page.getByRole('button', { name: 'Add a description' });
  await expect(marker).toBeVisible();
  await marker.click();
  const describing = page.getByRole('dialog', { name: 'Describe the image' });
  await describing.getByRole('textbox', { name: 'Description' }).fill('Our stores on a map of the north');
  await describing.getByRole('button', { name: 'Save description' }).click();
  await expect(page.getByRole('img', { name: 'Our stores on a map of the north' })).toBeVisible();
  await expect(marker).toHaveCount(0);

  // Pasted where the cursor is, as a screenshot is.
  await page.getByText('Start', { exact: true }).click();
  await page.keyboard.press('End');
  await pasteFiles(page, png('Screenshot 2026-12-26 at 10.00.00.png', 200, 100, { color: [0xd8, 0x1b, 0x60] }));
  await expect(page.getByRole('img', { name: 'Screenshot 2026-12-26 at 10.00.00' })).toBeVisible();

  // And picked, several at once, each in a row of its own, in order.
  await page.getByText('Start', { exact: true }).click();
  await page.keyboard.press('End');
  await pick(page, gif('dot.gif'), png('bars.png', 80, 60));
  await expect(page.getByRole('img', { name: 'dot' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'bars' })).toBeVisible();

  // Each is uploaded before it's saved, so Save waits for none.
  await expect(page.getByRole('status', { name: /^Uploading/ })).toHaveCount(0);
  await save(page);
  const rows = await imagesOf(request, document.id);
  expect(rows.map((r) => r.map((i) => i.description))).toEqual([
    ['dot'],
    ['bars'],
    ['Screenshot 2026-12-26 at 10.00.00'],
    ['Our stores on a map of the north'],
  ]);
  expect(rows[3]![0]).toMatchObject({ width: 400, height: 300 });

  // Read as saved, every image loads from Glint.
  await page.reload();
  for (const name of ['dot', 'bars', 'Screenshot 2026-12-26 at 10.00.00', 'Our stores on a map of the north']) {
    await expect.poll(() => loaded(page.getByRole('img', { name, exact: true }))).toBe(true);
  }
});

test('images let go below the text go at the end of the document, which a line shows while dragging', async ({
  page,
  data,
  request,
}) => {
  await travel(request, 'through Glint');
  const first = await upload(request, (await makeDocument(request, data, 'Elsewhere')).id, png('first.png', 40, 30));
  const document = await makeDocument(request, data, 'At the end', [
    { text: { markdown: 'Start' } },
    imageRow({ id: first.id, description: 'First' }),
    { text: { markdown: 'Last words' } },
  ]);
  await page.goto(`/documents/${document.id}`);
  await edit(page);
  // The cursor is elsewhere, at the start, which doesn't matter.
  await page.getByText('Start', { exact: true }).click();
  await page.keyboard.press('Home');

  const below = page.getByTestId('below-the-text');
  const dragging = await dragFilesOver(below, png('end.png', 60, 40));
  await expect(below).toHaveAttribute('data-dropping', 'true');
  await dragging.drop();
  await expect(below).not.toHaveAttribute('data-dropping');
  await expect.poll(() => loaded(page.getByRole('img', { name: 'end' }))).toBe(true);
  // A second goes after it.
  await dropFiles(below, png('after.png', 60, 40));
  await expect(page.getByRole('img', { name: 'after' })).toBeVisible();
  await expect(page.getByRole('status', { name: /^Uploading/ })).toHaveCount(0);
  await save(page);

  const { document: saved } = await call<{ document: { blocks: { text?: { markdown: string }; row?: { figures: { image: SavedImage }[] } }[] } }>(
    request,
    'DocumentService/GetDocument',
    { id: document.id },
  );
  expect(saved.blocks.map((b) => b.text?.markdown ?? b.row!.figures[0]!.image.description)).toEqual([
    'Start',
    'First',
    'Last words',
    'end',
    'after',
  ]);
});

test('an image’s caption is inside a frame around it, as wide as the image', async ({ page, data, request }) => {
  await travel(request, 'through Glint');
  const document = await makeDocument(request, data, 'Framed');
  const image = await upload(request, document.id, png('small.png', 300, 200));
  const { version } = (
    await call<{ document: { version: string } }>(request, 'DocumentService/GetDocument', { id: document.id })
  ).document;
  await call(request, 'DocumentService/UpdateDocument', {
    id: document.id,
    version,
    input: { name: 'Framed', blocks: [{ row: { height: 360, split: 6, figures: [{ image: { id: image.id, description: 'A small one', caption: 'Smaller than the *text*' } }] } }] },
  });
  await page.goto(`/documents/${document.id}`);
  const img = page.getByRole('img', { name: 'A small one' });
  await expect.poll(() => loaded(img)).toBe(true);
  const figure = page.locator('figure', { has: img });
  const caption = figure.locator('figcaption');
  await expect(caption.locator('em')).toHaveText('text');
  // The frame hugs the image, which is narrower than the text, and the caption is the frame's bottom.
  const [frame, picture, words] = (await Promise.all([figure, img, caption].map((l) => l.boundingBox()))) as {
    x: number;
    y: number;
    width: number;
    height: number;
  }[];
  expect(Math.round(frame!.width)).toBe(300);
  expect(words!.x).toBe(frame!.x);
  expect(words!.width).toBe(frame!.width);
  expect(Math.round(picture!.width)).toBe(298);
  expect(Math.abs(words!.y - (picture!.y + picture!.height))).toBeLessThan(1);
});

test('an image is shown only to those who can open its document, and not once it’s taken out', async ({
  page,
  data,
  request,
  viewerPage,
  playwright,
}) => {
  await travel(request, 'through Glint');
  const name = madeUpWord();
  const document = await makeDocument(request, data, name);
  const image = await upload(request, document.id, png('north.png', 120, 80));
  const { version } = (
    await call<{ document: { version: string } }>(request, 'DocumentService/GetDocument', { id: document.id })
  ).document;
  await call(request, 'DocumentService/UpdateDocument', {
    id: document.id,
    version,
    input: { name, blocks: [imageRow({ id: image.id, description: 'Sales in the north' })] },
  });

  // Not to someone signed out, nor to a Viewer it isn't shared with, who learn nothing of it.
  const signedOut = await playwright.request.newContext({ storageState: { cookies: [], origins: [] } });
  expect((await signedOut.get(`${glintURL}/images/${image.id}`)).status()).toBe(404);
  await signedOut.dispose();
  expect((await viewerPage.request.get(`${glintURL}/images/${image.id}`)).status()).toBe(404);

  await page.goto(`/documents/${document.id}`);
  await page.getByRole('button', { name: 'Share…' }).click();
  const sharing = page.getByRole('dialog', { name: `Share ${name}` });
  await sharing.getByRole('combobox', { name: 'Add people or groups' }).fill('vera');
  await page.getByRole('option', { name: viewer.name }).click();
  await sharing.getByRole('button', { name: 'Add', exact: true }).click();
  await sharing.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Document shared')).toBeVisible();

  // Shared, the Viewer sees it, and it's sent as it was uploaded.
  await viewerPage.goto(`/documents/${document.id}`);
  await expect.poll(() => loaded(viewerPage.getByRole('img', { name: 'Sales in the north' }))).toBe(true);
  const sent = await viewerPage.request.get(`${glintURL}/images/${image.id}`);
  expect(sent.status()).toBe(200);
  expect(sent.headers()['content-type']).toBe('image/png');
  // Never run as a page, nor read as anything but an image.
  expect(sent.headers()['x-content-type-options']).toBe('nosniff');
  expect(sent.headers()['content-security-policy']).toBe("default-src 'none'; sandbox");
  expect(sent.headers()['content-disposition']).toMatch(/^inline/);
  expect(Buffer.compare(await sent.body(), png('north.png', 120, 80).buffer)).toBe(0);

  // Taken out and saved, it's gone for everyone.
  await edit(page);
  await page.getByRole('img', { name: 'Sales in the north' }).hover();
  await page.getByRole('button', { name: 'Remove Sales in the north' }).click();
  await save(page);
  expect((await viewerPage.request.get(`${glintURL}/images/${image.id}`)).status()).toBe(404);
  expect((await request.get(`${glintURL}/images/${image.id}`)).status()).toBe(404);
});

test('a duplicated document has copies of its images, so each stands apart from the other', async ({ page, data, request }) => {
  await travel(request, 'through Glint');
  const document = await makeDocument(request, data, 'Original');
  const image = await upload(request, document.id, png('chart.png', 60, 40));
  const { version } = (
    await call<{ document: { version: string } }>(request, 'DocumentService/GetDocument', { id: document.id })
  ).document;
  await call(request, 'DocumentService/UpdateDocument', {
    id: document.id,
    version,
    input: { name: 'Original', blocks: [imageRow({ id: image.id, description: 'Refunds by week' })] },
  });

  await page.goto(`/documents/${document.id}`);
  await page.getByRole('button', { name: 'Duplicate…' }).click();
  await page.getByRole('dialog', { name: 'Duplicate document' }).getByRole('button', { name: 'Duplicate' }).click();
  await expect(page.getByRole('heading', { name: 'Original (copy)', level: 2 })).toBeVisible();
  const copyId = new URL(page.url()).pathname.split('/').pop()!;
  expect(copyId).not.toBe(document.id);

  const [[copied]] = (await imagesOf(request, copyId)) as [[SavedImage]];
  expect(copied.id).not.toBe(image.id);
  expect(copied.description).toBe('Refunds by week');
  await expect.poll(() => loaded(page.getByRole('img', { name: 'Refunds by week' }))).toBe(true);

  // Deleting the original leaves the copy's image as it was.
  await call(request, 'DocumentService/DeleteDocument', { id: document.id });
  expect((await request.get(`${glintURL}/images/${image.id}`)).status()).toBe(404);
  expect((await request.get(`${glintURL}/images/${copied.id}`)).status()).toBe(200);
});

test('a file that isn’t an image Glint keeps is refused, saying why, and a photo that says where it was taken says so once', async ({
  page,
  data,
  request,
}) => {
  await travel(request, 'through Glint');
  await page.addInitScript(() => localStorage.removeItem('glint.toldOfPhotoLocations'));
  const document = await makeDocument(request, data, 'Photos', [{ text: { markdown: 'Start' } }]);
  await page.goto(`/documents/${document.id}`);
  await edit(page);
  const editor = page.getByRole('textbox', { name: 'Document text' });

  // Told by what's in it, not by its name.
  await dropFiles(editor, svg('logo.png'), heic('IMG_0042.HEIC'));
  await expect(page.getByText('logo.png wasn’t added')).toBeVisible();
  await expect(page.getByText(/SVG images aren’t accepted, since they can hold scripts/)).toBeVisible();
  await expect(page.getByText('IMG_0042.HEIC wasn’t added')).toBeVisible();
  await expect(page.getByText(/HEIC photos aren’t accepted/)).toBeVisible();
  await expect(page.getByRole('figure')).toHaveCount(0);

  // The server refuses them too, whatever the page does.
  const query = new URLSearchParams({ document: document.id, name: 'logo.png' });
  const refused = await request.post(`${glintURL}/images?${query}`, { data: svg('logo.png').buffer });
  expect(refused.status()).toBe(400);
  expect(((await refused.json()) as { message: string }).message).toMatch(/^SVG images aren.t accepted/);

  // A photo's location goes with it, which it says the first time only.
  await dropFiles(editor, png('beach.png', 50, 50, { located: true }));
  await expect(page.getByRole('img', { name: 'beach' })).toBeVisible();
  const told = page.getByText('This photo says where it was taken');
  await expect(told).toBeVisible();
  await expect(page.getByText('Anyone who can open the document can see it.')).toBeVisible();
  await page.getByRole('alert').filter({ has: told }).getByRole('button').click();
  await expect(told).toHaveCount(0);
  await dropFiles(editor, png('pier.png', 50, 50, { located: true }));
  await expect(page.getByRole('img', { name: 'pier' })).toBeVisible();
  await expect(told).toHaveCount(0);
});

test('images travel directly from the bucket only once Check finds the bucket takes them from Glint’s pages', async ({
  page,
  data,
  request,
  problems,
}) => {
  await travel(request, 'through Glint');
  await page.goto('/settings/content');
  const direct = page.getByRole('radio', { name: 'Directly from the bucket' });
  const throughGlint = page.getByRole('radio', { name: 'Through Glint' });
  await expect(throughGlint).toBeChecked();

  // A bucket without a CORS rule for Glint doesn't take files from its pages, so nothing changes.
  await page.route(`${imageBucket.endpoint}/**`, (route) =>
    route.request().method() === 'PUT' ? route.abort('accessdenied') : route.fallback(),
  );
  await direct.click();
  const failed = page.getByRole('alert').filter({ hasText: 'The bucket doesn’t work directly yet' });
  await expect(failed).toBeVisible();
  await expect(failed).toContainText('The bucket didn’t take a file sent from this page.');
  await expect(failed).toContainText(`lets pages at ${glintURL} send it images`);
  await expect(failed).toContainText(`"AllowedOrigins": [\n      "${glintURL}"`);
  await expect(throughGlint).toBeChecked();
  expect((await call<{ settings: { throughGlint?: boolean } }>(request, 'SettingsService/GetImageSettings')).settings)
    .toMatchObject({ throughGlint: true });
  problems.expect(new RegExp(`failed request: ${imageBucket.endpoint}/`));

  // With one, Check passes, and images go straight between browsers and the bucket.
  await page.unrouteAll();
  await direct.click();
  await expect(page.getByText('The bucket works directly')).toBeVisible();
  await expect(direct).toBeChecked();

  const document = await makeDocument(request, data, 'Direct', [{ text: { markdown: 'Start' } }]);
  const sentTo: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'PUT' || r.url().includes('/images')) {
      sentTo.push(`${r.method()} ${new URL(r.url()).origin}`);
    }
  });
  await page.goto(`/documents/${document.id}`);
  await edit(page);
  await page.getByText('Start', { exact: true }).click();
  await pick(page, png('direct.png', 90, 60));
  await expect.poll(() => loaded(page.getByRole('img', { name: 'direct' }))).toBe(true);
  await save(page);
  // Sent to the bucket, and loaded from it once Glint has said where.
  expect(sentTo).toContain(`PUT ${imageBucket.endpoint}`);
  expect(sentTo).toContain(`GET ${glintURL}`);
  expect(sentTo).toContain(`GET ${imageBucket.endpoint}`);
  expect(sentTo).not.toContain(`POST ${glintURL}`);
  problems.expect(toTheBucket);
  await travel(request, 'through Glint');
});

test('an AI app adds an image to a document, then saves the document with it', async ({ page, data, request }) => {
  await travel(request, 'through Glint');
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const document = await makeDocument(request, data, 'Made by an app');
  const app = await connectAIApp(request, { change: true });
  const uploaded = await app.callTool('upload_document_image', {
    document_id: document.id,
    file_name: 'refunds.png',
    data: png('refunds.png', 300, 200).buffer.toString('base64'),
  });
  expect(uploaded.isError, uploaded.content[0]?.text).toBeFalsy();
  const { image } = JSON.parse(uploaded.content[0]!.text) as { image: SavedImage };
  expect(image).toMatchObject({ description: 'refunds', width: 300, height: 200 });

  // Not shown till it's saved into the document.
  const read = JSON.parse((await app.callTool('get_document', { id: document.id })).content[0]!.text) as {
    document: { version: string };
  };
  const saved = await app.callTool('update_document', {
    id: document.id,
    version: read.document.version,
    input: {
      name: 'Made by an app',
      blocks: [{ row: { height: 360, split: 6, figures: [{ image: { id: image.id, description: 'Refunds by week, as a bar chart' } }] } }],
    },
  });
  expect(saved.isError, saved.content[0]?.text).toBeFalsy();
  await page.goto(`/documents/${document.id}`);
  await expect.poll(() => loaded(page.getByRole('img', { name: 'Refunds by week, as a bar chart' }))).toBe(true);

  // An SVG is refused, saying why.
  const refused = await app.callTool('upload_document_image', {
    document_id: document.id,
    file_name: 'refunds.svg',
    data: svg('refunds.svg').buffer.toString('base64'),
  });
  expect(refused.isError).toBe(true);
  expect(refused.content[0]!.text).toMatch(/SVG images aren.t accepted/);
});

test('an entry’s copy of a document has images of its own, for whoever can read the entry', async ({
  page,
  viewerPage,
  data,
  request,
}) => {
  await travel(request, 'through Glint');
  const document = await makeDocument(request, data, 'Pictures');
  const shop = await upload(request, document.id, png('shop.png', 300, 200));
  await call(request, 'DocumentService/UpdateDocument', {
    id: document.id,
    version: 1,
    input: { name: 'Pictures', blocks: [{ text: { markdown: 'Start' } }, imageRow({ id: shop.id, description: 'Our shop' })] },
  });
  const word = madeUpWord();
  await page.goto('/context/new');
  await page.getByText('Note', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(word);
  await page.getByRole('textbox', { name: 'Note' }).fill('What our shops look like.');
  await page.getByRole('radio', { name: 'Everywhere' }).check();
  await page.getByRole('button', { name: 'Attach a document' }).click();
  const dialog = page.getByRole('dialog', { name: 'Attach a document' });
  await dialog.getByText(data.folder.name).click();
  await dialog.getByRole('button', { name: 'Pictures' }).click();

  // Another image goes in before the entry is saved.
  await page.getByRole('button', { name: 'Edit document Pictures' }).click();
  await expect.poll(() => loaded(page.getByRole('img', { name: 'Our shop' }))).toBe(true);
  await page.getByText('Start', { exact: true }).click();
  await page.keyboard.press('End');
  await pick(page, png('sign.png', 120, 80));
  await expect.poll(() => loaded(page.getByRole('img', { name: 'sign' }))).toBe(true);
  await page.getByRole('button', { name: 'Use this document' }).click();
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByText('Applies everywhere')).toBeVisible();

  // The original's images go with it, and the entry's stay, for people who couldn't open the original too.
  await call(request, 'DocumentService/DeleteDocument', { id: document.id });
  expect((await request.get(`${glintURL}/images/${shop.id}`)).status()).toBe(404);
  await viewerPage.goto(page.url());
  await viewerPage.getByRole('link', { name: 'Pictures' }).click();
  for (const name of ['Our shop', 'sign']) {
    await expect.poll(() => loaded(viewerPage.getByRole('img', { name }))).toBe(true);
  }
});

test('a Glint whose environment sends images through it offers no choice, and never shows browsers the bucket', async ({
  page,
  data,
  request,
  problems,
}) => {
  // What was chosen before gives way to the environment, as when a Glint moves to a bucket of its own.
  await travel(request, 'directly');
  const url = `http://localhost:${otherGlintPorts.client}`;
  // The same Glint, database and all, started again beside the first with one more setting.
  const glint = spawn(glintBinary, {
    stdio: 'ignore',
    env: {
      ...glintEnvironment(),
      GLINT_BASE_URL: url,
      GLINT_MCP_URL: url,
      GLINT_CLIENT_PORT: String(otherGlintPorts.client),
      GLINT_RPC_PORT: String(otherGlintPorts.rpc),
      GLINT_MCP_PORT: String(otherGlintPorts.mcp),
      GLINT_IMAGES_THROUGH_GLINT: 'true',
    },
  });
  try {
    await expect.poll(() => request.get(`${url}/healthz`).then((r) => r.ok(), () => false)).toBe(true);

    await page.goto(`${url}/settings/content`);
    await expect(page.getByText('Images always travel through Glint here')).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Directly from the bucket' })).toHaveCount(0);
    const refused = await request.post(`${url}/glint.v1.SettingsService/UpdateImageSettings`, { data: { throughGlint: false } });
    expect(refused.ok()).toBe(false);
    expect(await refused.text()).toContain('GLINT_IMAGES_THROUGH_GLINT');

    const document = await makeDocument(request, data, 'Always through Glint', [{ text: { markdown: 'Start' } }]);
    const response = await page.goto(`${url}/documents/${document.id}`);
    expect(response!.headers()['content-security-policy']).not.toContain(imageBucket.endpoint);
    await edit(page);
    await page.getByText('Start', { exact: true }).click();
    await pick(page, png('always.png', 90, 60));
    await expect.poll(() => loaded(page.getByRole('img', { name: 'always' }))).toBe(true);
    await save(page);
    await page.reload();
    await expect.poll(() => loaded(page.getByRole('img', { name: 'always' }))).toBe(true);
    // Everything went to this Glint, and nothing to the bucket.
    problems.expect(new RegExp(`request to another address: ${url}/`));
  } finally {
    glint.kill('SIGTERM');
    await travel(request, 'through Glint');
  }
});
