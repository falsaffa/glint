import { useEffect, useState } from 'react';

import { schemaClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';

export type TableNames = { tables: string[] } | { failure: string };

/** The names of each connection's tables, such as "public.orders", loaded once for each while it's shown. */
export function useTableNames(connectionIds: string[]): Record<string, TableNames> {
  const [loaded, setLoaded] = useState<Record<string, TableNames>>({});
  const missing = connectionIds.filter((id) => id && !loaded[id]).join(' ');

  useEffect(() => {
    if (!missing) {
      return;
    }
    const loading = new AbortController();
    for (const id of missing.split(' ')) {
      const keep = (names: TableNames) => !loading.signal.aborted && setLoaded((before) => ({ ...before, [id]: names }));
      schemaClient.getSchema({ connectionId: id, namesOnly: true }, { signal: loading.signal }).then(
        ({ tables }) => keep({ tables: tables.map(({ schema, name }) => `${schema}.${name}`) }),
        (error: unknown) => keep({ failure: errorMessage(error) }),
      );
    }
    return () => loading.abort();
  }, [missing]);

  return loaded;
}
