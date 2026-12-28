import { chartClient, dashboardClient, filterClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { FoundTarget } from '../query/querySlice';
import type { TextOptions } from './ValuePicker';

/**
 * A text target to read values for: in SQL being written, or in a saved chart
 * or dashboard chart, whose SQL the server has. Saved ones need only access to
 * the chart, so they work for Viewers, who never get the SQL.
 */
export type TextSource =
  | { connectionId: string | null; sql: string; target: string }
  | { chartId: string; target: string }
  | { dashboardId: string; chartId: string; target: string };

function listValues(source: TextSource) {
  if ('dashboardId' in source) {
    return dashboardClient.listDashboardFilterValues(source);
  }
  if ('chartId' in source) {
    return chartClient.listChartFilterValues(source);
  }
  return filterClient.listFilterValues({ connectionId: source.connectionId!, query: source.sql, target: source.target });
}

/**
 * The values a text filter can offer: those its targets' columns hold, read
 * by the server, and those written in the SQL. A target that isn't a plain
 * column offers only what's written.
 */
export async function textOptions(sources: TextSource[], written: string[] = []): Promise<TextOptions> {
  const values = new Set(written);
  let more = false;
  let problem: string | undefined;
  const results = await Promise.allSettled(
    sources.filter((s) => !('connectionId' in s) || s.connectionId).map(listValues),
  );
  for (const result of results) {
    if (result.status === 'fulfilled') {
      result.value.values.forEach((v) => values.add(v));
      more ||= result.value.more;
    } else {
      problem = errorMessage(result.reason);
    }
  }
  return { values: [...values].sort((a, b) => a.localeCompare(b)), more, problem };
}

/** The values for a filter on a saved chart, as saved, with any written in its SQL. */
export function savedTextOptions(chartId: string, targets: string[], written: FoundTarget[] = []): Promise<TextOptions> {
  return textOptions(
    targets.map((target) => ({ chartId, target })),
    written.flatMap((t) => (t.written?.kind === 'text' ? t.written.values : [])),
  );
}

/** The values for a filter on the Query page, from the targets found in its SQL. */
export function foundTextOptions(
  connectionId: string | null,
  sql: string,
  targets: FoundTarget[],
): Promise<TextOptions> {
  return textOptions(
    targets.map((t) => ({ connectionId, sql, target: t.target })),
    targets.flatMap((t) => (t.written?.kind === 'text' ? t.written.values : [])),
  );
}
