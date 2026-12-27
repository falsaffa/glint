import { chartClient, contextClient, dashboardClient, documentClient } from '../../api/clients';
import {
  AttachmentKind,
  type AttachedChart,
  type AttachedDashboard,
  type AttachedDocument,
  type ContextAttachment,
} from '../../gen/glint/v1/context_pb';
import type { DashboardChart as DashboardChartMessage } from '../../gen/glint/v1/dashboard_content_pb';
import { contentFromMessage, contentToInput, type Dashboard, type DashboardChart } from '../dashboards/dashboardSlice';
import {
  blocksFromMessage,
  blocksToInput,
  chartsOf,
  copyOfChart,
  fromMessage,
  imageUploadsFromMessage,
  maxCharts,
  newRow,
  valuesStillUsed,
  type Block,
  type Document,
  type ImageUploads,
} from '../documents/documentSlice';
import { kindFromProto, kindToProto } from '../filters/value';
import type { EntryChart } from './EntryChartEditor';

/** What can be attached. */
export type AttachedKind = 'chart' | 'dashboard' | 'document';

/** What an attachment holds: the entry's own copy. */
export type AttachedContent =
  | { kind: 'chart'; chart: EntryChart }
  | { kind: 'dashboard'; dashboard: Dashboard }
  /** With whether and how images are added to it. */
  | { kind: 'document'; document: Document; imageUploads: ImageUploads };

/** An attachment while its entry is edited. */
export interface AttachmentDraft {
  key: number;
  /** Empty for one that isn't saved yet. */
  id: string;
  kind: AttachedKind;
  name: string;
  description: string;
  /** The titles of a dashboard's or a document's charts. */
  titles: string[];
  /** What it holds, once it's added or changed here. Null leaves what's saved, which the server has. */
  content: AttachedContent | null;
}

/** Whose attachment it is. A suggestion's isn't on the entry yet. */
export type Holder = { contextId: string } | { suggestionId: string };

/** Where an attachment opens on a page of its own. */
export const attachedPath = (holder: Holder, id: string) =>
  'contextId' in holder ? `/context/${holder.contextId}/attached/${id}` : `/context/suggestions/${holder.suggestionId}/attached/${id}`;

export function kindOf({ outline, content }: ContextAttachment): AttachedKind {
  if (outline?.kind === AttachmentKind.DASHBOARD || content.case === 'dashboard') {
    return 'dashboard';
  }
  return outline?.kind === AttachmentKind.DOCUMENT || content.case === 'document' ? 'document' : 'chart';
}

export const kindLabels: Record<AttachedKind, string> = { chart: 'Chart', dashboard: 'Dashboard', document: 'Document' };

/** What an attachment is and what's on it, in a few words, such as "Dashboard with Sales, Refunds". */
export const whatItIs = (kind: AttachedKind, titles: string[]) =>
  titles.length > 0 ? `${kindLabels[kind]} with ${titles.join(', ')}` : kindLabels[kind];

/** Whether two attachments hold the same, and say the same about it. */
export const sameAttachment = (a: ContextAttachment, b: ContextAttachment) =>
  a.id === b.id && a.name === b.name && a.description === b.description && a.outline?.fingerprint === b.outline?.fingerprint;

/** A copy of a dashboard, as one that's in no folder. */
export const dashboardFrom = (name: string, content: Pick<AttachedDashboard, 'charts' | 'texts' | 'filters'>): Dashboard => ({
  ...contentFromMessage(content),
  id: 'attached',
  folderId: '',
  name,
  description: '',
  version: 0,
  access: 'none',
  folderAccess: 'none',
  cacheMinutes: null,
  defaultCacheMinutes: 0,
});

/** A copy of a document, as one that's in no folder. */
export const documentFrom = (name: string, { blocks }: Pick<AttachedDocument, 'blocks'>): Document => ({
  id: 'attached',
  folderId: '',
  name,
  description: '',
  tags: [],
  version: 0,
  createdBy: '',
  createdWith: '',
  updatedBy: '',
  updatedAt: null,
  blocks: blocksFromMessage(blocks),
  access: 'none',
  folderAccess: 'none',
});

export const chartFrom = ({ connectionId, query: sql, config, filters }: Pick<AttachedChart, 'connectionId' | 'query' | 'config' | 'filters'>): EntryChart => ({
  connectionId,
  sql,
  config,
  filters: filters.map(({ id, name, kind, targets }) => ({ id, name, kind: kindFromProto(kind), targets: [...targets] })),
});

/** What saving sends of what an attachment holds. */
export function contentToSend(content: AttachedContent) {
  if (content.kind === 'dashboard') {
    return { case: 'dashboard' as const, value: contentToInput(content.dashboard) };
  }
  if (content.kind === 'document') {
    return { case: 'document' as const, value: { blocks: blocksToInput(content.document.blocks) } };
  }
  const { connectionId, sql, config, filters } = content.chart;
  return {
    case: 'chart' as const,
    value: { connectionId, query: sql, config, filters: filters.map((f) => ({ ...f, kind: kindToProto(f.kind) })) },
  };
}

/** Something that can't be attached or changed, with a message for the user. */
export class CantAttach extends Error {}

const noConnection = (title: string) => `The database of “${title}” was deleted, so it can’t be attached. Choose another for it first.`;
const cantQuery = (title: string) =>
  `You can’t query the database of “${title}”, so you can’t attach it. Ask an admin for Can query on it.`;

/** Whether the user can copy a chart, which its database and theirs to query it decide. Throws what to say if not. */
function check(title: string, { connectionId, canQuery }: Pick<DashboardChartMessage, 'connectionId' | 'canQuery'>) {
  if (!connectionId) {
    throw new CantAttach(noConnection(title));
  }
  if (!canQuery) {
    throw new CantAttach(cantQuery(title));
  }
}

/**
 * Puts a copy of each saved chart that a document links to in its place, as it
 * is now, so that nothing in the entry changes by itself. A link to one that
 * was deleted shows nothing, and is left out.
 */
export function ownCharts(blocks: Block[]): Promise<Block[]> {
  const own = async (block: Block): Promise<Block[]> => {
    if (block.kind !== 'link' || block.target !== 'chart') {
      return [block];
    }
    const { state, name } = block.shown;
    if (state === 'deleted') {
      return [];
    }
    if (state === 'no-access') {
      throw new CantAttach('It shows a chart that you can’t open, so it can’t be attached. Take that chart out of it first.');
    }
    const { chart } = await chartClient.getChart({ id: block.targetId });
    check(name, chart!);
    const copy = copyOfChart({ ...chart!, title: chart!.name });
    copy.fixedValues = valuesStillUsed({ filters: copy.filters, fixedValues: block.fixedValues });
    return [newRow(copy)];
  };
  return Promise.all(blocks.map(own)).then((parts) => parts.flat());
}

/** Copies a saved chart, dashboard, or document as it is now. From then on, changing it doesn't change the copy. */
export async function copyToAttach(kind: AttachedKind, id: string): Promise<Omit<AttachmentDraft, 'key'>> {
  if (kind === 'chart') {
    const { chart } = await chartClient.getChart({ id });
    const { name, description } = chart!;
    check(name, chart!);
    return { id: '', kind, name, description, titles: [], content: { kind, chart: chartFrom(chart!) } };
  }
  if (kind === 'document') {
    const { document: found, imageUploads } = await documentClient.getDocument({ id });
    const { name, description, blocks } = fromMessage(found!);
    const document = { ...documentFrom(name, { blocks: [] }), blocks: await ownCharts(blocks) };
    const charts = chartsOf(document);
    charts.forEach((chart) => check(chart.title, { connectionId: chart.connectionId ?? '', canQuery: !!chart.canQuery }));
    if (charts.length > maxCharts) {
      throw new CantAttach(`With copies of the charts it links to, it would hold ${charts.length} charts. A document holds at most ${maxCharts}.`);
    }
    const titles = charts.map((c) => c.title);
    return { id: '', kind, name, description, titles, content: { kind, document, imageUploads: imageUploadsFromMessage(imageUploads) } };
  }
  const { dashboard } = await dashboardClient.getDashboard({ id });
  const { name, description, charts } = dashboard!;
  charts.forEach((chart) => check(chart.title, chart));
  return { id: '', kind, name, description, titles: charts.map((c) => c.title), content: { kind, dashboard: dashboardFrom(name, dashboard!) } };
}

/** What an attachment holds, to change it: as changed here already, or else as saved. */
export async function openToChange({ id, name, content }: AttachmentDraft, holder: Holder | null): Promise<AttachedContent> {
  if (content) {
    return content;
  }
  const { attachment, imageUploads } = await contextClient.getContextAttachment({ ...holder, id });
  const saved = attachment!.content;
  if (saved.case === 'dashboard') {
    return { kind: 'dashboard', dashboard: dashboardFrom(name, saved.value) };
  }
  if (saved.case === 'document') {
    return { kind: 'document', document: documentFrom(name, saved.value), imageUploads: imageUploadsFromMessage(imageUploads) };
  }
  if (saved.case !== 'chart' || !saved.value.query) {
    throw new CantAttach(`You can’t query the database of “${name}”, so you can’t change it. You can remove it.`);
  }
  return { kind: 'chart', chart: chartFrom(saved.value) };
}

/** Why a chart in an attached dashboard or document isn't shown to the user, who didn't get its SQL. */
export function hiddenReason({ sql, connectionId }: Pick<DashboardChart, 'sql' | 'connectionId'>): string | undefined {
  if (sql) {
    return undefined;
  }
  return connectionId ? 'You can’t query this chart’s database.' : 'This chart’s database was deleted.';
}
