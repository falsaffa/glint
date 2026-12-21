import { filterClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { FoundTarget } from '../query/querySlice';
import type { TextOptions } from './ValuePicker';

/** A text target, as ListFilterValues reads it. */
export interface TextSource {
  connectionId: string | null;
  sql: string;
  target: string;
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
    sources
      .filter((s) => s.connectionId)
      .map((s) => filterClient.listFilterValues({ connectionId: s.connectionId!, sql: s.sql, target: s.target })),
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
