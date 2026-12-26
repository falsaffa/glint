import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { DocumentSchema } from '../../gen/glint/v1/document_pb';
import { LinkKind, LinkState, type DocumentBlock, type DocumentChart } from '../../gen/glint/v1/document_content_pb';
import { FilterKind } from '../../gen/glint/v1/filter_pb';
import { FolderAccess } from '../../gen/glint/v1/folder_pb';
import { renderRoutes } from '../../test-utils';
import { encodeChoice } from '../filters/value';
import { DocumentPage } from './DocumentPage';

const api = vi.hoisted(() => ({
  getDocument: vi.fn(),
  runDocumentChart: vi.fn(),
  runChart: vi.fn(),
  listFolders: vi.fn(() => Promise.resolve({ folders: [] as object[] })),
  recordOpened: vi.fn(() => Promise.resolve({})),
  updateDocument: vi.fn(),
  createDocument: vi.fn(),
  listTags: vi.fn(() => Promise.resolve({ tags: [] as object[] })),
}));
vi.mock('../../api/clients', () => ({ chartClient: api, documentClient: api, folderClient: api, searchClient: api }));
vi.mock('../../charts/EChart', () => ({
  default: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
}));

/** Stands in for the browser's IntersectionObserver, so a test says what's near the screen. */
class Observer {
  static all = new Set<Observer>();
  targets = new Set<Element>();
  constructor(private callback: IntersectionObserverCallback) {
    Observer.all.add(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  disconnect() {
    Observer.all.delete(this);
  }
  /** Says that every watched element that matches is near the screen. */
  static near(matches: (target: Element) => boolean) {
    act(() => {
      for (const observer of [...Observer.all]) {
        const entries = [...observer.targets].filter(matches).map((target) => ({ target, isIntersecting: true }));
        if (entries.length > 0) {
          observer.callback(entries as unknown as IntersectionObserverEntry[], observer as unknown as IntersectionObserver);
        }
      }
    });
  }
}

const config = '{"version": 1, "type": "pie", "slices": {"column": "city"}, "value": {"column": "total"}}';
const result = {
  outcome: {
    case: 'result',
    value: {
      columns: [
        { name: 'city', type: 'text' },
        { name: 'total', type: 'int8' },
      ],
      rows: [{ values: [{ text: 'Oslo' }, { text: '1' }] }],
      truncated: false,
      durationMs: 1n,
    },
  },
};

function chart(id: string, title: string, more: Partial<DocumentChart> = {}): DocumentBlock {
  return {
    id: `row-${id}`,
    content: {
      case: 'row',
      value: {
        height: 360,
        split: 6,
        figures: [{ content: { case: 'chart', value: { id, title, connectionId: 'c1', config, ...more } } }],
      },
    },
  } as DocumentBlock;
}

const text = (id: string, markdown: string) => ({ id, content: { case: 'text', value: { markdown } } }) as DocumentBlock;

function link(id: string, kind: LinkKind, state: LinkState, target: object = {}, more: object = {}): DocumentBlock {
  return {
    id,
    content: { case: 'link', value: { kind, targetId: `${id}-target`, target: { state, ...target }, ...more } },
  } as DocumentBlock;
}

function document(blocks: DocumentBlock[], more: object = {}) {
  return create(DocumentSchema, {
    id: 'd1',
    folderId: 'f',
    name: 'Why refunds rose',
    description: 'They doubled on December 14, then fell back.',
    version: 3n,
    createdBy: 'Ada Lovelace',
    createdWith: 'Claude',
    updatedBy: 'Ada Lovelace',
    updatedAt: timestampFromMs(Date.UTC(2026, 11, 20, 12)),
    access: FolderAccess.EDITOR,
    folderAccess: FolderAccess.EDITOR,
    blocks,
    ...more,
  });
}

beforeEach(() => {
  Observer.all.clear();
  vi.stubGlobal('IntersectionObserver', Observer);
  api.getDocument.mockReset();
  api.runDocumentChart.mockReset().mockResolvedValue(result);
  api.updateDocument.mockReset();
  api.createDocument.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const open = () =>
  renderRoutes(
    [
      { path: '/documents/:documentId', element: <DocumentPage /> },
      { path: '*', element: <p>Elsewhere</p> },
    ],
    '/documents/d1',
  );

const ran = () => api.runDocumentChart.mock.calls.map(([request]) => (request as { chartId: string }).chartId);

test('a document reads as a title, a lede, a byline, and its text', async () => {
  api.getDocument.mockResolvedValue({
    document: document([text('t1', '# What happened\n\nRefunds rose **sharply**.')]),
  });
  open();
  expect(await screen.findByRole('heading', { name: 'Why refunds rose' })).toBeTruthy();
  expect(screen.getByText('They doubled on December 14, then fell back.')).toBeTruthy();
  expect(screen.getByText(/^By Ada Lovelace, with Claude · Last changed [^·]*$/)).toBeTruthy();
  // Its own headings go one step down, so none outranks the title.
  const heading = await screen.findByRole('heading', { name: 'What happened' });
  expect(heading.tagName).toBe('H3');
  expect(screen.getByText('sharply').tagName).toBe('STRONG');
  await waitFor(() => expect(api.recordOpened).toHaveBeenCalled());
});

test('charts run as they come near the screen, at most 4 at once, and one failing doesn’t stop the others', async () => {
  const blocks = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => chart(id, `Chart ${id}`));
  api.getDocument.mockResolvedValue({ document: document(blocks) });
  const answers: Record<string, (value: unknown) => void> = {};
  api.runDocumentChart.mockImplementation(
    ({ chartId }: { chartId: string }) => new Promise((resolve) => (answers[chartId] = resolve)),
  );
  open();
  await screen.findByRole('figure', { name: 'Chart a' });
  // Nothing runs until it's near.
  expect(api.runDocumentChart).not.toHaveBeenCalled();

  Observer.near((target) => ['a', 'b'].includes((target as HTMLElement).dataset.chartId ?? ''));
  await waitFor(() => expect(ran()).toEqual(['a', 'b']));
  Observer.near(() => true);
  await waitFor(() => expect(ran()).toEqual(['a', 'b', 'c', 'd']));

  await act(async () => answers.a!({ outcome: { case: 'error', value: { message: 'relation "refunds" does not exist' } } }));
  await waitFor(() => expect(ran()).toEqual(['a', 'b', 'c', 'd', 'e']));
  await act(async () => answers.b!(result));
  await waitFor(() => expect(ran()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']));

  const a = screen.getByRole('figure', { name: 'Chart a' });
  expect(within(a).getByText('relation "refunds" does not exist')).toBeTruthy();
  expect(await within(screen.getByRole('figure', { name: 'Chart b' })).findByRole('img')).toBeTruthy();
  // Each chart runs once a visit, however often it comes near.
  Observer.near(() => true);
  expect(ran()).toHaveLength(6);
  // The server reads each chart's SQL and fixed values itself.
  expect(api.runDocumentChart).toHaveBeenCalledWith({ documentId: 'd1', chartId: 'a' }, expect.anything());
});

test('a chart says what slice of the data it shows, and its caption keeps only inline Markdown', async () => {
  api.getDocument.mockResolvedValue({
    document: document([
      chart('a', 'Refunds by city', {
        filters: [
          { id: 'when', name: 'Refunded at', kind: FilterKind.DATE, targets: ['main/where/refunded_at'] },
          { id: 'region', name: 'Region', kind: FilterKind.TEXT, targets: ['main/where/region'] },
        ],
        fixedValues: [
          {
            filterId: 'when',
            value: {
              value: {
                case: 'time',
                value: {
                  range: {
                    case: 'absolute',
                    value: { from: { value: '2026-12-08', inclusive: true }, to: { value: '2026-12-15', inclusive: false } },
                  },
                },
              },
            },
          },
          { filterId: 'region', value: { value: { case: 'text', value: { values: ['North'] } } } },
        ],
        caption: 'Most came from **Leeds**. # Not a heading <b>nor HTML</b>',
      } as Partial<DocumentChart>),
      chart('gone', 'Orders', { connectionId: '' }),
    ]),
  });
  open();
  const figure = await screen.findByRole('figure', { name: 'Refunds by city' });
  expect(within(figure).getByText('Dec 8 – Dec 14, 2026 · Region: North')).toBeTruthy();
  const caption = figure.querySelector('figcaption')!;
  expect((await within(caption).findByText('Leeds')).tagName).toBe('STRONG');
  expect(caption.querySelector('h1, h2, h3, b')).toBeNull();
  expect(caption.textContent).toContain('<b>nor HTML</b>');
  // Readers can't change the values: there's no filter bar.
  expect(screen.queryByRole('button', { name: /Refunded at|Region/ })).toBeNull();

  // A chart whose database is gone says so, and never runs.
  Observer.near(() => true);
  const orders = screen.getByRole('figure', { name: 'Orders' });
  expect(within(orders).getByText(/database connection was deleted. Edit the document/)).toBeTruthy();
  await waitFor(() => expect(ran()).toEqual(['a']));
});

test('a linked chart shows whole, with its values, and other links are cards, each only as the reader may see it', async () => {
  api.runChart.mockResolvedValue(result);
  api.getDocument.mockResolvedValue({
    document: document([
      link(
        'l1',
        LinkKind.CHART,
        LinkState.OPEN,
        {
          name: 'Refunds by day',
          description: 'Every refund, by the day it was made',
          folderName: 'Finance',
          chartType: 'pie',
          config,
          connectionId: 'c1',
          filters: [
            { id: 'region', name: 'Region', kind: FilterKind.TEXT, targets: ['main/where/region'] },
            { id: 'gone', name: 'Removed since', kind: FilterKind.TEXT, targets: ['main/where/x'] },
          ],
        },
        {
          fixedValues: [
            { filterId: 'region', value: { value: { case: 'text', value: { values: ['North'] } } } },
            // The chart lost this filter after the link was saved: its value is left out.
            { filterId: 'lost', value: { value: { case: 'text', value: { values: ['Old'] } } } },
          ],
        },
      ),
      link('l2', LinkKind.DASHBOARD, LinkState.OPEN, { name: 'Revenue', folderName: 'Sales' }),
      link('l3', LinkKind.CHART, LinkState.NO_ACCESS),
      link('l4', LinkKind.DOCUMENT, LinkState.DELETED),
    ]),
  });
  open();
  const linked = await screen.findByRole('figure', { name: 'Refunds by day' });
  // It's marked as linked, so it isn't taken for one of the document's own.
  expect(within(linked).getByText('Linked')).toBeTruthy();
  expect(within(linked).getByText('Every refund, by the day it was made')).toBeTruthy();
  expect(within(linked).getByText('Region: North')).toBeTruthy();
  // Its title opens the chart with the values it's shown with.
  const title = within(linked).getByRole('link', { name: 'Refunds by day' });
  const region = encodeChoice({ kind: 'text', values: ['North'], negated: false });
  expect(title.getAttribute('href')).toBe(`/charts/l1-target?${new URLSearchParams({ 'f.region': region })}`);
  // Readers can't change the values: there's no filter bar.
  expect(within(linked).queryByRole('button', { name: /Region/ })).toBeNull();

  // It runs as it comes near, as the chart itself, with the reader's own access.
  Observer.near(() => true);
  expect(await within(linked).findByRole('img')).toBeTruthy();
  type Asked = { chartId: string; filters: { filterId: string; value: { case: string; value: { values: string[] } } }[] };
  const [asked] = api.runChart.mock.calls[0] as [Asked];
  expect(asked.chartId).toBe('l1-target');
  expect(asked.filters.map((f) => [f.filterId, f.value.case, f.value.value.values])).toEqual([['region', 'text', ['North']]]);
  expect(api.runDocumentChart).not.toHaveBeenCalled();

  const card = screen.getByRole('link', { name: /Revenue/ });
  expect(card.getAttribute('href')).toBe('/dashboards/l2-target');
  expect(within(card).getByText('In Sales')).toBeTruthy();
  expect(screen.getByText('A chart you don’t have access to').closest('a')).toBeNull();
  expect(screen.getByText('This document was deleted').closest('a')).toBeNull();
  expect(api.runChart).toHaveBeenCalledTimes(1);
});

test('an empty document says so, and one that can’t be opened says why', async () => {
  api.getDocument.mockResolvedValueOnce({ document: document([]) });
  const { router } = open();
  expect(await screen.findByText('This document is empty.')).toBeTruthy();

  api.getDocument.mockRejectedValueOnce(new Error('This document doesn’t exist any more.'));
  await act(() => router.navigate('/documents/d2'));
  expect(await screen.findByText('This document can’t be opened')).toBeTruthy();
});

/** Opens the document, and starts writing it. */
async function edit(blocks: DocumentBlock[]) {
  api.getDocument.mockResolvedValue({ document: document(blocks) });
  const rendered = open();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  await screen.findByRole('textbox', { name: 'Document text' });
  return rendered;
}

test('Edit writes the document in place, and Save sends it whole', async () => {
  const blocks = [text('t1', 'Refunds rose **sharply**.'), chart('a', 'By city')];
  await edit(blocks);
  const save = screen.getByRole('button', { name: 'Save' });
  // Nothing has changed yet.
  expect((save as HTMLButtonElement).disabled).toBe(true);

  fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Why refunds doubled' } });
  api.updateDocument.mockResolvedValue({ document: document(blocks, { name: 'Why refunds doubled', version: 4n }) });
  fireEvent.click(save);
  await screen.findByRole('heading', { name: 'Why refunds doubled' });
  const [request] = api.updateDocument.mock.calls[0]!;
  expect(request).toMatchObject({ id: 'd1', version: 3n, overwrite: false, input: { name: 'Why refunds doubled' } });
  // The body goes as it was: its text as written, and the chart with its id, so it stays the same chart.
  expect(request.input.blocks).toMatchObject([
    { id: 't1', content: { case: 'text', value: { markdown: 'Refunds rose **sharply**.' } } },
    { id: 'row-a', content: { case: 'row', value: { figures: [{ content: { value: { id: 'a', title: 'By city' } } }] } } },
  ]);
  expect(screen.queryByRole('textbox', { name: 'Document text' })).toBeNull();
});

test('Cancel drops the changes, asking first if there are any', async () => {
  await edit([text('t1', 'Some text.')]);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(await screen.findByRole('heading', { name: 'Why refunds rose' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Title' }), { target: { value: 'Another' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  const dialog = await screen.findByRole('dialog', { name: 'Discard changes?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Discard changes' }));
  expect(await screen.findByRole('heading', { name: 'Why refunds rose' })).toBeTruthy();
  expect(api.updateDocument).not.toHaveBeenCalled();
});

test('saving over someone else’s changes asks first, and Save anyway overwrites them', async () => {
  await edit([text('t1', 'Some text.')]);
  fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Mine' } });
  api.updateDocument.mockRejectedValueOnce(new ConnectError('Someone else saved it.', Code.Aborted));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const dialog = await screen.findByRole('dialog', { name: 'Someone else saved this document' });

  api.updateDocument.mockResolvedValueOnce({ document: document([text('t1', 'Some text.')], { name: 'Mine', version: 5n }) });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save anyway' }));
  await screen.findByRole('heading', { name: 'Mine' });
  expect(api.updateDocument.mock.calls[1]![0]).toMatchObject({ overwrite: true });
});

test('a reader who can’t edit is told why', async () => {
  api.getDocument.mockResolvedValue({ document: document([], { access: FolderAccess.VIEWER }) });
  open();
  const button = await screen.findByRole('button', { name: 'Edit' });
  expect(button.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(button);
  expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
});

test('Duplicate copies the document whole, under a new name', async () => {
  api.listFolders.mockResolvedValue({
    folders: [{ id: 'f', name: 'Finance', parentId: '', access: FolderAccess.EDITOR }],
  });
  const blocks = [text('t1', 'Some text.'), chart('a', 'By city')];
  api.getDocument.mockResolvedValue({ document: document(blocks) });
  api.createDocument.mockResolvedValue({ document: document(blocks, { id: 'd2', name: 'Why refunds rose (copy)' }) });
  const { router } = open();
  fireEvent.click(await screen.findByRole('button', { name: 'Duplicate…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Duplicate document' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Duplicate' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/documents/d2'));
  expect(api.createDocument.mock.calls[0]![0]).toMatchObject({
    folderId: 'f',
    input: { name: 'Why refunds rose (copy)', blocks: [{ id: 't1' }, { id: 'row-a' }] },
  });
});

test('Settings shows the tags and who made it, with which AI app', async () => {
  api.getDocument.mockResolvedValue({ document: document([], { tags: ['refunds', 'December'] }) });
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
  const panel = await screen.findByRole('dialog', { name: 'Settings' });
  const tags = within(panel).getByRole('group', { name: 'Tags' });
  expect(within(tags).getByText('refunds')).toBeTruthy();
  expect(within(tags).getByText('December')).toBeTruthy();
  expect(within(panel).getByText('Ada Lovelace, with Claude')).toBeTruthy();
  // They change only while editing.
  expect(within(panel).queryByRole('combobox')).toBeNull();
  expect(within(panel).getByText(/Edit the document to change them/)).toBeTruthy();
  // They don't show on the page.
  expect(screen.getAllByText('December')).toHaveLength(1);
});

test('tags are written in Settings while editing, as they’re written elsewhere, and saved with the document', async () => {
  api.listTags.mockResolvedValue({ tags: [{ name: 'Refunds', documents: 3 }] });
  const blocks = [text('t1', 'Some text.')];
  await edit(blocks);
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  const panel = await screen.findByRole('dialog', { name: 'Settings' });
  const input = within(panel).getByRole('combobox', { name: 'Tags' });
  await waitFor(() => expect(api.listTags).toHaveBeenCalled());
  fireEvent.focus(input);
  fireEvent.click(input);
  for (const tag of ['refunds', 'Holidays', 'holidays']) {
    fireEvent.change(input, { target: { value: tag } });
    fireEvent.keyDown(input, { key: 'Enter' });
  }
  expect(input.getAttribute('maxlength')).toBe('40');
  fireEvent.click(within(panel).getByRole('button', { name: 'Close settings' }));

  api.updateDocument.mockResolvedValue({ document: document(blocks, { tags: ['Refunds', 'Holidays'], version: 4n }) });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.updateDocument).toHaveBeenCalled());
  expect(api.updateDocument.mock.calls[0]![0]).toMatchObject({ input: { tags: ['Refunds', 'Holidays'] } });
});

test('without an image bucket, Insert › Image is off and says why', async () => {
  await edit([text('t1', 'Some text.')]);
  fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
  const item = await screen.findByRole('menuitem', { name: /^Image…/ });
  expect(item.hasAttribute('disabled') || item.getAttribute('data-disabled') === 'true').toBe(true);
  expect(item.textContent).toContain('Images need an image bucket, which an Admin sets up');
});
