import { timestampDate } from '@bufbuild/protobuf/wkt';
import { useCallback, useEffect, useRef, useState } from 'react';

import { chartClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';

export interface ChartRow {
  id: string;
  folderId: string;
  name: string;
  description: string;
  /** The config's type, such as "series". */
  type: string;
  /** Who saved it last, or empty if they're gone. */
  updatedBy: string;
  updatedAt: Date | null;
}

interface Loaded {
  folderId: string;
  charts: ChartRow[] | null;
  error: string | null;
}

/** Loads the charts directly inside a folder. Call `reload` after changing one. */
export function useCharts(folderId: string | undefined) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // Only the latest folder's answer counts, if an older one arrives late.
  const latest = useRef(folderId);
  useEffect(() => {
    latest.current = folderId;
  }, [folderId]);

  const reload = useCallback(async () => {
    if (!folderId) {
      return;
    }
    let next: Loaded;
    try {
      const { charts } = await chartClient.listCharts({ folderId });
      next = {
        folderId,
        error: null,
        charts: charts.map((chart) => ({
          id: chart.id,
          folderId: chart.folderId,
          name: chart.name,
          description: chart.description,
          type: chart.type,
          updatedBy: chart.updatedBy,
          updatedAt: chart.updatedAt ? timestampDate(chart.updatedAt) : null,
        })),
      };
    } catch (error) {
      next = { folderId, charts: null, error: errorMessage(error) };
    }
    if (latest.current === folderId) {
      setLoaded(next);
    }
  }, [folderId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const current = loaded?.folderId === folderId ? loaded : null;
  return { charts: current?.charts ?? null, error: current?.error ?? null, reload };
}

const kinds: Record<string, string> = { series: 'Bar and line chart', pie: 'Pie chart' };

export const chartKind = (type: string) => kinds[type] ?? 'Chart';
