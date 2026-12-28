import { eachSeries, type Analysis } from '../charts/analyze/analysis';
import { keptSettings } from '../charts/analyze/kept';
import type { ChartConfig } from '../charts/config';
import type { ChartData } from '../charts/resolve';
import { colorsFrom, type ChartColors } from '../charts/theme';
import { upgradeConfig } from '../charts/upgrade';
import { validateConfig, type Checked } from '../charts/validate';
import { answerKey } from './engine';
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
  totals?: ChartData['totals'];
  rowCount: number;
  truncated: boolean;
  colors: Parameters<typeof colorsFrom>[0];
  url: string;
  /** One for each series that the config's analysis names, in that order. In old conversations, only the first. */
  analysis?: Analysis[] | Analysis;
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
  /** What the lines it keeps from Analyze are drawn from, by the series they're about. */
  answers: Map<string, Analysis>;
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
  const { name, columns, rows, totals, truncated, rowCount, colors, url, analysis } = shown;
  const config = readConfig(shown.config);
  return {
    kind: 'chart',
    chart: {
      name,
      url: webAddress(url),
      config,
      data: rows && { columns: columns ?? [], rows, truncated, ...(totals && { totals }) },
      rowCount,
      colors: colorsFrom(colors),
      answers: config.ok ? readAnswers(config.value, [analysis ?? []].flat()) : new Map<string, Analysis>(),
    },
  };
}

/** Puts each answer with the series it's about. */
function readAnswers(config: ChartConfig, answers: Analysis[]): Map<string, Analysis> {
  const kept = keptSettings(config);
  const each = kept ? eachSeries(kept) : [];
  return new Map(answers.slice(0, each.length).map((answer, i) => [answerKey(each[i]!), answer]));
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
