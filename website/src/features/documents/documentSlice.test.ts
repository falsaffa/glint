import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { beforeEach, expect, test, vi } from 'vitest';

import { DashboardChartSchema } from '../../gen/glint/v1/dashboard_pb';
import { DocumentSchema, type DocumentBlock } from '../../gen/glint/v1/document_pb';
import { FolderAccess } from '../../gen/glint/v1/folder_pb';
import type { ChartFilter } from '../query/querySlice';
import {
  addChartToDocument,
  cantCopy,
  cantEdit,
  copyOfDashboardChart,
  fixedInWords,
  isPeriod,
  newChart,
  periodValue,
  saveChartToDocument,
  startingAtPeriod,
  pendingChart,
  newRow,
  valuesThatFit,
  withoutPending,
  type Block,
  type FixedValue,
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
  expect(shown[1]!.kind === 'row' && shown[1]!.figures.map((f) => f.chart.id)).toEqual([made.id]);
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
const dec = { start: '2026-12-01', end: '2026-12-07' };

test('a document’s period is its days, whole, and reads as them', () => {
  expect(periodValue(dec)).toEqual({
    kind: 'date',
    time: {
      kind: 'absolute',
      from: { value: '2026-12-01', inclusive: true },
      to: { value: '2026-12-08', inclusive: false },
    },
  });
  expect(fixedInWords({ filters: [date], fixedValues: [{ filterId: 'at', value: periodValue(dec) }] })).toBe(
    'Dec 1 – Dec 7, 2026',
  );
  expect(isPeriod(periodValue(dec), dec)).toBe(true);
  // Through Dec 7 is the same days as before Dec 8.
  const through = {
    kind: 'date',
    time: { kind: 'absolute', from: { value: '2026-12-01', inclusive: true }, to: { value: '2026-12-07', inclusive: true } },
  } as const;
  expect(isPeriod(through, dec)).toBe(true);
  expect(isPeriod(periodValue({ start: '2026-12-01', end: '2026-12-08' }), dec)).toBe(false);
  expect(isPeriod({ kind: 'date', time: { kind: 'relative', relative: 'last', count: 7, unit: 'day' } }, dec)).toBe(false);
  expect(isPeriod({ kind: 'any' }, dec)).toBe(false);
});

test('a chart’s one date filter starts at the period, unless it has a value already', () => {
  const north: FixedValue = { filterId: 'region', value: { kind: 'text', values: ['North'], negated: false } };
  expect(startingAtPeriod([date, region], [north], dec)).toEqual([north, { filterId: 'at', value: periodValue(dec) }]);
  expect(startingAtPeriod([date, region], [north], null)).toEqual([north]);
  const own: FixedValue = { filterId: 'at', value: { kind: 'date', time: { kind: 'all' } } };
  expect(startingAtPeriod([date], [own], dec)).toEqual([own]);
  // With two, which one the document is about isn't known.
  expect(startingAtPeriod([date, { ...date, id: 'shipped' }], [], dec)).toEqual([]);
  expect(startingAtPeriod([region], [], dec)).toEqual([]);
});

test('a relative period says that it moves', () => {
  const words = (time: Extract<FixedValue['value'], { kind: 'date' }>['time']) =>
    fixedInWords({ filters: [date], fixedValues: [{ filterId: 'at', value: { kind: 'date', time } }] });
  expect(words({ kind: 'relative', relative: 'last', count: 30, unit: 'day' })).toBe('Last 30 days, up to today');
  expect(words({ kind: 'relative', relative: 'this', count: 0, unit: 'month' })).toBe('This month, up to today');
  expect(words({ kind: 'relative', relative: 'previous', count: 0, unit: 'week' })).toBe(
    'Previous week, counted from today',
  );
});

test('a chart added to a document with a period starts at it', async () => {
  const document = stored(3n, []);
  document.document.period = { $typeName: 'glint.v1.DocumentPeriod', start: dec.start, end: dec.end };
  api.getDocument.mockResolvedValue(document);
  api.updateDocument.mockResolvedValue(stored(4n, []));
  await addChartToDocument('d1', newChart({ ...fields, filters: [date] }));
  const { input } = api.updateDocument.mock.calls[0]![0] as {
    input: { blocks: { content: { value: { figures: { content: { value: { fixedValues: object[] } } }[] } } }[] };
  };
  expect(input.blocks[0]!.content.value.figures[0]!.content.value.fixedValues).toMatchObject([{ filterId: 'at' }]);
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
