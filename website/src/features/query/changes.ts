import type { ChartDraft } from '../../charts/draft';
import type { RootState } from '../../store';

/** JSON with every object's keys in order, so that equal values give equal text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );
}

/** What a chart config is, ignoring spacing and the order of its settings. */
export function configKey(draft: ChartDraft | null): string {
  if (!draft) {
    return '';
  }
  try {
    return canonicalJson(JSON.parse(draft.json));
  } catch {
    return `text:${draft.json}`;
  }
}

/**
 * Whether leaving would lose something. For a saved chart, that's a change to
 * its name, description, database, SQL, chart, or filters. For a new one,
 * anything in it, or if an AI app's link opened it, a change to it. Running the query, switching between table and chart, and
 * choosing periods for filters don't count.
 */
export function hasChanges({ query }: RootState): boolean {
  const { saved, shown } = query;
  if (!saved && shown) {
    // The link opens it again as it was.
    return (
      query.name !== shown.name ||
      query.description.trim() !== '' ||
      query.connectionId !== shown.connectionId ||
      query.sql !== shown.sql ||
      configKey(query.chart) !== configKey(shown.draft) ||
      query.filters.list.length > 0
    );
  }
  if (!saved) {
    return (
      query.sql.trim() !== '' ||
      query.name.trim() !== '' ||
      query.description.trim() !== '' ||
      query.chart !== null ||
      query.filters.list.length > 0
    );
  }
  return (
    query.name !== saved.name ||
    query.description !== saved.description ||
    query.connectionId !== saved.connectionId ||
    query.sql !== saved.sql ||
    configKey(query.chart) !== configKey(saved.draft) ||
    canonicalJson(query.filters.list) !== canonicalJson(saved.filters)
  );
}
