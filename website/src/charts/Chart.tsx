import { Alert, Box, Center, List, Loader, Stack } from '@mantine/core';
import { lazy, memo, Suspense, useMemo } from 'react';

import type { AnalyzeSettings, Span } from './analyze/analysis';
import { hourNow } from './analyze/clock';
import { keptSettings } from './analyze/kept';
import { makeOverlay, type Overlay } from './analyze/overlay';
import { makeRequest } from './analyze/request';
import { useAnalysis } from './analyze/useAnalysis';
import { describeMissingLines } from './analyze/words';
import { useChartTheme } from './ChartColorsProvider';
import { compileChart } from './compile';
import type { ChartConfig } from './config';
import { resolveChart, type ChartData, type DrawnChart } from './resolve';
import { MatrixChart, TableChart } from './TableChart';
import { formatPath, type Problem } from './validate';

const EChart = lazy(() => import('./EChart'));

interface Props {
  config: ChartConfig;
  data: ChartData;
  /** In pixels, or "fill" to take the height of the parent, warnings included. */
  height?: number | 'fill';
  /** The least height to fill, in pixels. */
  minHeight?: number;
  /** What to draw of an analysis, while Analyze is open. Otherwise, it's what the chart keeps. */
  analyze?: ChartAnalysis | null;
  /** The time zone of the chart's database, if it's known, to tell which day isn't over. */
  timeZone?: string;
}

/** Keep it the same between renders, such as with useMemo. */
export interface ChartAnalysis {
  settings: AnalyzeSettings;
  /** Dates to mark, chosen under Analyze. */
  marked?: Span | null;
}

/** Draws a chart from its config and data, or explains why it can't. */
export const Chart = memo(function Chart({ config, data, height = 420, minHeight = 240, analyze = null, timeZone }: Props) {
  const theme = useChartTheme();
  const resolved = useMemo(() => resolveChart(config, data, theme.palette.length), [config, data, theme.palette.length]);
  // The lines appear once they're worked out. Until then, the chart is drawn without them.
  const settings = analyze?.settings ?? keptSettings(config);
  const { show } = settings ?? {};
  const marked = analyze?.marked;
  const exactly = !analyze;
  const now = hourNow(timeZone);
  const request = useMemo(() => {
    if (!settings || config.type !== 'series' || (settings.show.length === 0 && !marked)) {
      return null;
    }
    return makeRequest(config, data, now, settings, exactly);
  }, [config, data, now, settings, marked, exactly]);
  const state = useAnalysis(request);
  const analysis = state?.status === 'done' ? state.analysis : null;
  const overlay = useMemo(
    () =>
      analysis && show && resolved.ok && resolved.value.type === 'series'
        ? makeOverlay(resolved.value, analysis, show, marked)
        : null,
    [analysis, show, marked, resolved],
  );
  const option = useMemo(
    () =>
      resolved.ok && resolved.value.type !== 'table' && resolved.value.type !== 'matrix'
        ? compileChart(resolved.value, theme, overlay)
        : null,
    [resolved, theme, overlay],
  );

  if (!resolved.ok) {
    return <ChartProblems problems={resolved.problems} />;
  }
  const chart = resolved.value;
  const fill = height === 'fill';
  // Under Analyze, the panel says why. Anywhere else, the chart has to.
  let missing: string | null = null;
  if (!analyze && chart.type === 'series' && show && show.length > 0) {
    missing =
      state?.status === 'failed'
        ? 'The lines from Analyze aren’t shown, since they couldn’t be worked out.'
        : analysis && describeMissingLines(analysis, chart.config, show);
  }
  return (
    <Stack gap="xs" h={fill ? '100%' : undefined}>
      {[...chart.warnings, ...(missing ? [missing] : [])].map((warning) => (
        <Alert key={warning} color="yellow" p="xs" style={{ flexShrink: 0 }}>
          {warning}
        </Alert>
      ))}
      {/* The inner box takes its size from the outer one, so the canvas never stretches it. */}
      <Box pos="relative" h={fill ? undefined : height} flex={fill ? 1 : undefined} mih={fill ? minHeight : undefined}>
        <Box pos="absolute" inset={0}>
          {chart.type === 'table' ? (
            <TableChart chart={chart} />
          ) : chart.type === 'matrix' ? (
            <MatrixChart chart={chart} />
          ) : (
            <Suspense
              fallback={
                <Center h="100%">
                  <Loader aria-label="Loading chart" />
                </Center>
              }
            >
              <EChart option={option!} label={describe(chart, overlay)} />
            </Suspense>
          )}
        </Box>
      </Box>
    </Stack>
  );
});

export function ChartProblems({ problems }: { problems: Problem[] }) {
  return (
    // Beside a chart that fills the rest, it keeps its height, so the reason can be read.
    <Alert color="red" title="This chart can't be drawn" style={{ flexShrink: 0 }}>
      <List size="sm" listStyleType="none">
        {problems.map(({ path, message }, i) => (
          <List.Item key={i}>
            {path.length > 0 && <strong>{formatPath(path)}: </strong>}
            {message}
          </List.Item>
        ))}
      </List>
    </Alert>
  );
}

function describe(chart: DrawnChart, overlay: Overlay | null): string {
  const title = chart.config.title ? `${chart.config.title.text}. ` : '';
  if (chart.type === 'pie') {
    const { config, slices } = chart;
    return `${title}A pie chart of ${config.value.column} by ${config.slices.column}, with ${slices.length} ${slices.length === 1 ? 'slice' : 'slices'}.`;
  }
  if (chart.type === 'treemap') {
    const { config, groups } = chart;
    const tiles = groups.reduce((sum, group) => sum + group.tiles.length, 0);
    const by = config.groupBy ? `, grouped by ${config.groupBy.column}` : '';
    return `${title}A treemap of ${config.value.column} by ${config.tiles.column}, with ${tiles} ${tiles === 1 ? 'tile' : 'tiles'}${by}.`;
  }
  if (chart.type === 'funnel') {
    const { config, stages } = chart;
    return `${title}A funnel of ${config.value.column} through ${stages.length} ${stages.length === 1 ? 'stage' : 'stages'} of ${config.stages.column}.`;
  }
  if (chart.type === 'distribution') {
    const { config, bars, range, lines, total } = chart;
    const across = range ? ` from ${range.from} to ${range.to}` : '';
    const marks = lines.map(({ name, value }) => ` ${name.replace(' ≤', ' are at or below')} ${value}.`).join('');
    const values = `${total.toLocaleString()} ${total === 1 ? 'value' : 'values'} of ${config.values.label ?? config.values.column}`;
    return `${title}A distribution of ${values}${across}, in ${bars.length} ${bars.length === 1 ? 'bar' : 'bars'}.${marks}`;
  }
  if (chart.type === 'scatter') {
    const { config, groups } = chart;
    const points = groups.reduce((sum, group) => sum + group.points.length, 0);
    const by = config.colorBy ? `, colored by ${config.colorBy.column}` : '';
    return `${title}A scatter plot of ${config.y.label ?? config.y.column} against ${config.x.label ?? config.x.column}, with ${points} ${points === 1 ? 'point' : 'points'}${by}.`;
  }
  const { config, series, x } = chart;
  const types = [...new Set(config.series.map((item) => item.type))].join(' and ');
  const names = series.map((item) => item.name).join(', ');
  const size = x.type === 'category' ? `${x.labels.length} categories` : `values over ${x.type}`;
  const lines = overlay
    ? [
        overlay.band.length > 0 && 'expected range',
        overlay.trend && 'trend',
        ...overlay.lines.map(({ label }) => label.toLowerCase()),
      ].filter((line) => !!line)
    : [];
  // An overlay is about one series, which only needs naming if there are others.
  const whose = overlay && series.length > 1 ? ` of ${series[overlay.series]!.name}` : '';
  const added = lines.length > 0 ? ` It shows the ${new Intl.ListFormat('en').format(lines as string[])}${whose}.` : '';
  return `${title}A ${types} chart of ${names} by ${config.x.label ?? config.x.column}, with ${size}.${added}`;
}
