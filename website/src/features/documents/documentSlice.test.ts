import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { beforeEach, expect, test, vi } from 'vitest';

import { DashboardChartSchema } from '../../gen/glint/v1/dashboard_content_pb';
import { DocumentSchema } from '../../gen/glint/v1/document_pb';
import { DocumentBlockSchema, LinkKind, LinkState, type DocumentBlock } from '../../gen/glint/v1/document_content_pb';
import { FolderAccess } from '../../gen/glint/v1/folder_pb';
import type { ChartFilter } from '../query/querySlice';
import {
  addChartToDocument,
  cantCopy,
  cantEdit,
  copyOfDashboardChart,
  figureId,
  fixedInWords,
  fromMessage,
  newChart,
  resolveUpload,
  rowOf,
  toInput,
  uploadingImage,
  uploadsIn,
  withUploads,
  saveChartToDocument,
  pendingChart,
  newRow,
  valuesThatFit,
  withoutPending,
  type Block,
  type Document,
  type FixedValue,
  type RowBlock,
} from './documentSlice';

const api = vi.hoisted(() => ({ getDocument: vi.fn(), updateDocument: vi.fn() }));
vi.mock('../../api/clients', () => ({ chartClient: api, documentClient: api, queryClient: api }));

beforeEach(() => {
  api.getDocument.mockReset();
  api.updateDocument.mockReset();
});

const fields = {
  title: 'Orders',
  description: '',
  connectionId: 'c1',
  sql: 'SELECT 1',
  config: '{"version":1,"type":"table"}',
  filters: [] as ChartFilter[],
};

const text = (id: string, markdown: string) => ({ id, content: { case: 'text', value: { markdown } } }) as DocumentBlock;

function stored(version: bigint, blocks: DocumentBlock[], access = FolderAccess.EDITOR) {
  return {
    document: create(DocumentSchema, { id: 'd1', folderId: 'f', name: 'Refunds', version, access, blocks }),
  };
}

test('a value fits while its filter is there and of its kind; Any fits every kind', () => {
  const filters: ChartFilter[] = [
    { id: 'region', name: 'Region', kind: 'text', targets: ['t'] },
    { id: 'day', name: 'Day', kind: 'date', targets: ['d'] },
  ];
  const values: FixedValue[] = [
    { filterId: 'region', value: { kind: 'text', values: ['North'], negated: false } },
    { filterId: 'day', value: { kind: 'text', values: ['Monday'], negated: false } },
    { filterId: 'gone', value: { kind: 'any' } },
    { filterId: 'day', value: { kind: 'any' } },
  ];
  expect(valuesThatFit(values, filters).map((v) => `${v.filterId}:${v.value.kind}`)).toEqual([
    'region:text',
    'day:any',
  ]);
});

test('a chart still being made isn’t part of the document, nor a row left empty without it', () => {
  const made = newChart(fields);
  const blocks: Block[] = [
    { kind: 'text', id: 't', markdown: 'Hi' },
    newRow(pendingChart()),
    { ...newRow(made), figures: [{ kind: 'chart', chart: made }, { kind: 'chart', chart: pendingChart() }] },
  ];
  const shown = withoutPending(blocks);
  expect(shown.map((b) => b.kind)).toEqual(['text', 'row']);
  expect(shown[1]!.kind === 'row' && shown[1]!.figures.map(figureId)).toEqual([made.id]);
});

test('a copy has an id of its own, and a chart whose database can’t be queried isn’t copied', () => {
  const chart = create(DashboardChartSchema, { id: 'k', title: 'Sales', connectionId: 'c1', canQuery: true });
  const copy = copyOfDashboardChart(chart);
  expect(copy.id).not.toBe('k');
  expect(copy.title).toBe('Sales');
  expect(copy.caption).toBe('');
  expect(() => copyOfDashboardChart({ ...chart, canQuery: false })).toThrow(cantCopy);
});

test('a chart is added at the end of a document, and added again to what someone else saved meanwhile', async () => {
  const chart = newChart(
    { ...fields, filters: [{ id: 'region', name: 'Region', kind: 'text', targets: ['t'] }] },
    [{ filterId: 'region', value: { kind: 'text', values: ['North'], negated: false } }],
  );
  api.getDocument
    .mockResolvedValueOnce(stored(3n, [text('a', 'Intro')]))
    .mockResolvedValueOnce(stored(4n, [text('a', 'Intro'), text('b', 'Theirs')]));
  api.updateDocument
    .mockRejectedValueOnce(new ConnectError('changed', Code.Aborted))
    .mockResolvedValueOnce(stored(5n, []));
  await addChartToDocument('d1', chart);
  expect(api.updateDocument).toHaveBeenCalledTimes(2);
  const { version, input } = api.updateDocument.mock.calls[1]![0] as {
    version: bigint;
    input: { blocks: { content: { case: string; value: { figures?: { content: { value: object } }[] } } }[] };
  };
  expect(version).toBe(4n);
  expect(input.blocks.map((b) => b.content.case)).toEqual(['text', 'text', 'row']);
  expect(input.blocks[2]!.content.value.figures![0]!.content.value).toMatchObject({
    id: chart.id,
    title: 'Orders',
    fixedValues: [{ filterId: 'region' }],
  });
});

test('a chart isn’t added to a document that can only be read, nor twice after another conflict', async () => {
  api.getDocument.mockResolvedValue(stored(3n, [], FolderAccess.VIEWER));
  await expect(addChartToDocument('d1', newChart(fields))).rejects.toThrow(cantEdit);
  expect(api.updateDocument).not.toHaveBeenCalled();

  api.getDocument.mockResolvedValue(stored(3n, []));
  api.updateDocument.mockRejectedValue(new ConnectError('changed', Code.Aborted));
  await expect(addChartToDocument('d1', newChart(fields))).rejects.toThrow();
  expect(api.updateDocument).toHaveBeenCalledTimes(2);
});

const date: ChartFilter = { id: 'at', name: 'Ordered at', kind: 'date', targets: ['d'] };
const region: ChartFilter = { id: 'region', name: 'Region', kind: 'text', targets: ['t'] };

test('a relative period says that it moves', () => {
  const words = (time: Extract<FixedValue['value'], { kind: 'date' }>['time']) =>
    fixedInWords({ filters: [date], fixedValues: [{ filterId: 'at', value: { kind: 'date', time } }] });
  expect(words({ kind: 'relative', relative: 'last', count: 30, unit: 'day' })).toBe('Last 30 days, up to today');
  expect(words({ kind: 'relative', relative: 'this', count: 0, unit: 'month' })).toBe('This month, up to today');
  expect(words({ kind: 'relative', relative: 'previous', count: 0, unit: 'week' })).toBe(
    'Previous week, counted from today',
  );
});

const storedRow = (version: bigint, chartId: string) =>
  stored(version, [
    text('a', 'Intro'),
    {
      id: 'r',
      content: {
        case: 'row',
        value: {
          height: 360,
          split: 6,
          figures: [
            {
              content: {
                case: 'chart',
                value: { ...fields, id: chartId, caption: 'Since the sale', filters: [], fixedValues: [], canQuery: true },
              },
            },
          ],
        },
      },
    } as unknown as DocumentBlock,
  ]);

test('an opened chart is saved back into its place, with its caption and the values chosen, again after a conflict', async () => {
  api.getDocument.mockResolvedValueOnce(storedRow(3n, 'c1')).mockResolvedValueOnce(storedRow(4n, 'c1'));
  api.updateDocument
    .mockRejectedValueOnce(new ConnectError('changed', Code.Aborted))
    .mockResolvedValueOnce(storedRow(5n, 'c1'));
  const values: FixedValue[] = [
    { filterId: 'region', value: { kind: 'text', values: ['South'], negated: false } },
    // A value for a filter it doesn't have is left out.
    { filterId: 'gone', value: { kind: 'any' } },
  ];
  const saved = await saveChartToDocument('d1', 'c1', {
    fields: { ...fields, title: 'Orders by region', filters: [region], canQuery: true },
    fixedValues: values,
  });
  expect(saved?.version).toBe(5);
  const { version, input } = api.updateDocument.mock.calls[1]![0] as {
    version: bigint;
    input: { blocks: { content: { value: { figures?: { content: { value: object } }[] } } }[] };
  };
  expect(version).toBe(4n);
  expect(input.blocks[1]!.content.value.figures![0]!.content.value).toMatchObject({
    id: 'c1',
    title: 'Orders by region',
    caption: 'Since the sale',
    fixedValues: [{ filterId: 'region' }],
  });
  expect((input.blocks[1]!.content.value.figures![0]!.content.value as { fixedValues: object[] }).fixedValues).toHaveLength(1);
});

test('an opened chart someone removed from the document isn’t saved into it', async () => {
  api.getDocument.mockResolvedValue(storedRow(3n, 'other'));
  expect(await saveChartToDocument('d1', 'c1', { fields: { ...fields, canQuery: true }, fixedValues: [] })).toBeNull();
  expect(api.updateDocument).not.toHaveBeenCalled();
  api.getDocument.mockResolvedValue(stored(3n, [], FolderAccess.VIEWER));
  await expect(saveChartToDocument('d1', 'c1', { fields: { ...fields, canQuery: true }, fixedValues: [] })).rejects.toThrow(
    cantEdit,
  );
});

const documentOf = (blocks: Block[]): Document => ({
  id: 'd1',
  folderId: 'f1',
  name: 'Notes',
  description: '',
  tags: [],
  version: 1,
  createdBy: '',
  createdWith: '',
  updatedBy: '',
  updatedAt: null,
  blocks,
  access: 'editor',
  folderAccess: 'editor',
});

test('an image is saved once it’s uploaded, keeping what was written for it meanwhile', () => {
  const uploading = uploadingImage('k1', 'Folder/Q3  sales.png');
  expect(uploading.image).toMatchObject({ id: 'k1', description: 'Q3 sales', namedByFile: true });
  const row: Block = { ...rowOf(uploading), figures: [{ ...uploading, image: { ...uploading.image, caption: 'By *region*' } }] };
  const image = { id: 'i1', description: 'Q3 sales', caption: '', width: 640, height: 480, size: 1000, namedByFile: true };

  // Until it's done, it isn't saved.
  expect(toInput(documentOf([row])).blocks).toEqual([]);
  expect(uploadsIn([row])).toEqual(['k1']);
  const sending = { kind: 'sending' as const, documentId: 'd1', name: 'Q3  sales.png', progress: 0.5 };
  expect(withUploads([row], { k1: sending })).toEqual([row]);

  const done = { kind: 'done' as const, documentId: 'd1', name: 'Folder/Q3  sales.png', image };
  const finished = withUploads([row], { k1: done })[0]!;
  expect(finished).toMatchObject({ figures: [{ kind: 'image', image: { ...image, caption: 'By *region*' } }] });
  expect((finished as RowBlock).figures[0]).not.toHaveProperty('upload');
  expect(uploadsIn([finished])).toEqual([]);
  expect(toInput(documentOf([finished])).blocks).toEqual([
    {
      id: row.id,
      content: {
        case: 'row',
        value: {
          height: row.height,
          split: row.split,
          wide: false,
          figures: [{ content: { case: 'image', value: { id: 'i1', description: 'Q3 sales', caption: 'By *region*' } } }],
        },
      },
    },
  ]);

  // A description written while it uploaded is kept, and it's no longer only the file's name.
  const described = { ...uploading, image: { ...uploading.image, description: 'Sales by region in Q3' } };
  expect(resolveUpload(described, done).image).toMatchObject({ id: 'i1', description: 'Sales by region in Q3', namedByFile: false });
});

test('an image and a wide row are read as they were saved', () => {
  const message = create(DocumentSchema, {
    id: 'd1',
    blocks: [
      {
        id: 'b1',
        content: {
          case: 'row',
          value: {
            height: 360,
            split: 6,
            wide: true,
            figures: [
              {
                content: {
                  case: 'image',
                  value: { id: 'i1', description: 'A map', caption: 'Stores', width: 800, height: 600, size: 2048n },
                },
              },
            ],
          },
        },
      },
    ],
  });
  expect(fromMessage(message).blocks).toEqual([
    {
      kind: 'row',
      id: 'b1',
      height: 360,
      split: 6,
      wide: true,
      figures: [
        {
          kind: 'image',
          image: { id: 'i1', description: 'A map', caption: 'Stores', width: 800, height: 600, size: 2048, namedByFile: false },
        },
      ],
    },
  ]);
});

test('a link card’s caption is read as it was saved, whether or not the reader can open what it points to, and saved back', () => {
  const card = (id: string, state: LinkState, caption: string): DocumentBlock =>
    create(DocumentBlockSchema, {
      id,
      content: {
        case: 'link',
        value: { kind: LinkKind.DOCUMENT, targetId: `doc-${id}`, target: { state, name: 'Last year' }, caption },
      },
    });
  const read = fromMessage(
    create(DocumentSchema, {
      id: 'd1',
      blocks: [card('l1', LinkState.OPEN, 'For **comparison**.'), card('l2', LinkState.NO_ACCESS, 'Ask Ada.'), card('l3', LinkState.OPEN, '')],
    }),
  );
  expect(read.blocks.map((b) => (b.kind === 'link' ? b.caption : null))).toEqual(['For **comparison**.', 'Ask Ada.', '']);
  expect(toInput(read).blocks.map((b) => (b.content.case === 'link' ? b.content.value.caption : null))).toEqual([
    'For **comparison**.',
    'Ask Ada.',
    '',
  ]);
});
