import { filterClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { FoundTarget } from '../query/querySlice';
import type { TextOptions } from './ValuePicker';

/**
 * The values a text filter can offer: those its targets' columns hold, read
 * by the server, and those written in the SQL. A target that isn't a plain
 * column offers only what's written.
 */
export async function textOptions(
  connectionId: string | null,
  sql: string,
  targets: FoundTarget[],
): Promise<TextOptions> {
  const values = new Set(targets.flatMap((t) => (t.written?.kind === 'text' ? t.written.values : [])));
  let more = false;
  let problem: string | undefined;
  if (connectionId) {
    const results = await Promise.allSettled(
      targets.map((t) => filterClient.listFilterValues({ connectionId, sql, target: t.target })),
    );
    for (const result of results) {
      if (result.status === 'fulfilled') {
        result.value.values.forEach((v) => values.add(v));
        more ||= result.value.more;
      } else {
        problem = errorMessage(result.reason);
      }
    }
  }
  return { values: [...values].sort((a, b) => a.localeCompare(b)), more, problem };
}
