import { timestampDate } from '@bufbuild/protobuf/wkt';
import { useCallback, useEffect, useRef, useState } from 'react';

import { chartClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';

/** A chart, a dashboard, or a document, as a folder lists it. */
export interface ChartRow {
  kind: 'chart' | 'dashboard' | 'document';
  id: string;
  folderId: string;
  name: string;
  description: string;
  /** A chart config's type, such as "series". Empty for a dashboard or a document. */
  type: string;
  /** How many charts a dashboard or a document holds. */
  chartCount: number;
  /** How many images a document shows. */
  imageCount: number;
  /** Whether a dashboard has text. */
  hasText: boolean;
  /** Who saved it last, or empty if they're gone. */
  updatedBy: string;
  updatedAt: Date | null;
}

interface Loaded {
  folderId: string;
  charts: ChartRow[] | null;
  error: string | null;
}

/** Loads the charts, dashboards, and documents directly inside a folder. Call `reload` after changing one. */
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
      const { charts, dashboards, documents } = await chartClient.listCharts({ folderId });
      next = {
        folderId,
        error: null,
        charts: [
          ...charts.map((chart) => ({
            kind: 'chart' as const,
            id: chart.id,
            folderId: chart.folderId,
            name: chart.name,
            description: chart.description,
            type: chart.type,
            chartCount: 0,
            imageCount: 0,
            hasText: false,
            updatedBy: chart.updatedBy,
            updatedAt: chart.updatedAt ? timestampDate(chart.updatedAt) : null,
          })),
          ...dashboards.map((dashboard) => ({
            kind: 'dashboard' as const,
            id: dashboard.id,
            folderId: dashboard.folderId,
            name: dashboard.name,
            description: dashboard.description,
            type: '',
            chartCount: dashboard.chartCount,
            imageCount: 0,
            hasText: dashboard.textCount > 0,
            updatedBy: dashboard.updatedBy,
            updatedAt: dashboard.updatedAt ? timestampDate(dashboard.updatedAt) : null,
          })),
          ...documents.map((document) => ({
            kind: 'document' as const,
            id: document.id,
            folderId: document.folderId,
            name: document.name,
            description: document.description,
            type: '',
            chartCount: document.chartCount,
            imageCount: document.imageCount,
            hasText: false,
            updatedBy: document.updatedBy,
            updatedAt: document.updatedAt ? timestampDate(document.updatedAt) : null,
          })),
        ],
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

const kinds: Record<string, string> = {
  series: 'Bar and line chart',
  pie: 'Pie chart',
  distribution: 'Distribution chart',
};

export const chartKind = (type: string) => kinds[type] ?? 'Chart';

/** What a folder's row says it is, such as "Pie chart" or "Dashboard". */
export const itemKind = (row: ChartRow) =>
  row.kind === 'dashboard' ? 'Dashboard' : row.kind === 'document' ? 'Document' : chartKind(row.type);

const pages = { chart: 'charts', dashboard: 'dashboards', document: 'documents' };

/** Where a folder's row leads. */
export const itemPath = ({ kind, id }: Pick<ChartRow, 'kind' | 'id'>) => `/${pages[kind]}/${id}`;
