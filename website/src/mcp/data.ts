import type { Analysis } from '../charts/analyze/analysis';
import type { ChartConfig } from '../charts/config';
import type { ChartData } from '../charts/resolve';
import { colorsFrom, type ChartColors } from '../charts/theme';
import { upgradeConfig } from '../charts/upgrade';
import { validateConfig, type Checked } from '../charts/validate';
import type { ToolResult } from './host';

/** Where a result holds the chart. It matches chartKey in backend/internal/mcpserver/view.go. */
const chartKey = 'glint/chart';

/** The chart as the server sends it. It matches chartData in backend/internal/mcpserver/view.go. */
interface ShownData {
  name: string;
  config: unknown;
  columns: ChartData['columns'] | null;
  /** Null if there are too many to send. */
  rows: ChartData['rows'] | null;
  rowCount: number;
  truncated: boolean;
  colors: Parameters<typeof colorsFrom>[0];
  url: string;
  timeZone: string;
  analysis?: Analysis;
}

export interface ShownChart {
  name: string;
  /** Opens it in Glint. Null if it isn't a web address. */
  url: string | null;
  config: Checked<ChartConfig>;
  /** Null if it has too many rows to show here. */
  data: ChartData | null;
  rowCount: number;
  colors: ChartColors;
  timeZone: string;
  /** What the lines it keeps from Analyze are drawn from, if it has any. */
  analysis: Analysis | null;
}

export type Answer =
  | { kind: 'chart'; chart: ShownChart }
  /** The tool failed, which the AI app reads too. */
  | { kind: 'error'; message: string }
  /** The app didn't pass the chart on. The link may still be there. */
  | { kind: 'missing'; url: string | null };

/** Reads what one of Glint's tools answered. */
export function readAnswer(result: ToolResult): Answer {
  const text = result.content?.find((item) => item.type === 'text')?.text ?? '';
  const read = parse(text);
  if (result.isError) {
    const error = read?.error as { message?: unknown } | undefined;
    return { kind: 'error', message: typeof error?.message === 'string' ? error.message : text };
  }
  const shown = result._meta?.[chartKey] as ShownData | undefined;
  if (typeof shown !== 'object' || shown === null) {
    return { kind: 'missing', url: webAddress(read?.url) };
  }
  const { name, columns, rows, truncated, rowCount, colors, url, timeZone, analysis } = shown;
  return {
    kind: 'chart',
    chart: {
      name,
      url: webAddress(url),
      config: readConfig(shown.config),
      data: rows && { columns: columns ?? [], rows, truncated },
      rowCount,
      colors: colorsFrom(colors),
      timeZone,
      analysis: analysis ?? null,
    },
  };
}

function parse(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' ? (value as Record<string, unknown> | null) : null;
  } catch {
    return null;
  }
}

function readConfig(config: unknown): Checked<ChartConfig> {
  const upgraded = upgradeConfig(config);
  return upgraded.ok ? validateConfig(upgraded.value) : { ok: false, problems: [{ path: [], message: upgraded.message }] };
}

const webAddress = (url: unknown) => (typeof url === 'string' && /^https?:\/\//.test(url) ? url : null);
