import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  DocumentSchema,
  LinkKind,
  LinkState,
  type DocumentBlock,
  type DocumentChart,
} from '../../gen/glint/v1/document_pb';
import { FilterKind } from '../../gen/glint/v1/filter_pb';
import { FolderAccess } from '../../gen/glint/v1/folder_pb';
import { renderRoutes } from '../../test-utils';
import { DocumentPage } from './DocumentPage';

const api = vi.hoisted(() => ({
  getDocument: vi.fn(),
  runDocumentChart: vi.fn(),
  listFolders: vi.fn(() => Promise.resolve({ folders: [] as object[] })),
  recordOpened: vi.fn(() => Promise.resolve({})),
}));
vi.mock('../../api/clients', () => ({ documentClient: api, folderClient: api, searchClient: api }));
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

function link(id: string, kind: LinkKind, state: LinkState, target: object = {}): DocumentBlock {
  return {
    id,
    content: { case: 'link', value: { kind, targetId: `${id}-target`, target: { state, ...target } } },
  } as DocumentBlock;
}

function document(blocks: DocumentBlock[]) {
  return create(DocumentSchema, {
    id: 'd1',
    folderId: 'f',
    name: 'Why refunds rose',
    description: 'They doubled on December 14, then fell back.',
    period: { start: '2026-12-14', end: '2026-12-14' },
    version: 3n,
    createdBy: 'Ada Lovelace',
    createdWith: 'Claude',
    updatedBy: 'Ada Lovelace',
    updatedAt: timestampFromMs(Date.UTC(2026, 11, 20, 12)),
    access: FolderAccess.EDITOR,
    folderAccess: FolderAccess.EDITOR,
    blocks,
  });
}

beforeEach(() => {
  Observer.all.clear();
  vi.stubGlobal('IntersectionObserver', Observer);
  api.getDocument.mockReset();
  api.runDocumentChart.mockReset().mockResolvedValue(result);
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
  expect(screen.getByText(/By Ada Lovelace, with Claude · Last changed .* · About Dec 14, 2026/)).toBeTruthy();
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

test('link cards show only what the reader may see of their items', async () => {
  api.getDocument.mockResolvedValue({
    document: document([
      link('l1', LinkKind.CHART, LinkState.OPEN, {
        name: 'Refunds by day',
        description: 'Every refund, by the day it was made',
        folderName: 'Finance',
        chartType: 'series',
      }),
      link('l2', LinkKind.DASHBOARD, LinkState.OPEN, { name: 'Revenue' }),
      link('l3', LinkKind.CHART, LinkState.NO_ACCESS),
      link('l4', LinkKind.DOCUMENT, LinkState.DELETED),
    ]),
  });
  open();
  const chartCard = await screen.findByRole('link', { name: /Refunds by day/ });
  expect(chartCard.getAttribute('href')).toBe('/charts/l1-target');
  expect(within(chartCard).getByText('In Finance')).toBeTruthy();
  expect(within(chartCard).getByText('Every refund, by the day it was made')).toBeTruthy();
  // A picture of its type, never its data, and nothing runs to show it.
  expect(within(chartCard).getByTestId('picture-series')).toBeTruthy();
  expect(screen.getByRole('link', { name: /Revenue/ }).getAttribute('href')).toBe('/dashboards/l2-target');
  expect(screen.getByText('A chart you don’t have access to').closest('a')).toBeNull();
  expect(screen.getByText('This document was deleted').closest('a')).toBeNull();
  expect(api.runDocumentChart).not.toHaveBeenCalled();
});

test('an empty document says so, and one that can’t be opened says why', async () => {
  api.getDocument.mockResolvedValueOnce({ document: document([]) });
  const { router } = open();
  expect(await screen.findByText('This document is empty.')).toBeTruthy();

  api.getDocument.mockRejectedValueOnce(new Error('This document doesn’t exist any more.'));
  await act(() => router.navigate('/documents/d2'));
  expect(await screen.findByText('This document can’t be opened')).toBeTruthy();
});
