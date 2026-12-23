import { Alert, Box, List, Stack } from '@mantine/core';
import { memo, useMemo } from 'react';

import { AbTestChart } from './AbTestChart';
import { useChartTheme } from './ChartColorsProvider';
import { compileChart } from './compile';
import type { ChartConfig } from './config';
import { LazyEChart } from './LazyEChart';
import { resolveChart, type ChartData, type DrawnChart, type ResolvedChart } from './resolve';
import { MatrixChart, TableChart } from './TableChart';
import { formatPath, type Problem } from './validate';

interface Props {
  config: ChartConfig;
  data: ChartData;
  /** In pixels, or "fill" to take the height of the parent, warnings included. */
  height?: number | 'fill';
  /** The least height to fill, in pixels. */
  minHeight?: number;
}

/** Draws a chart from its config and data, or explains why it can't. */
export const Chart = memo(function Chart({ config, data, height = 420, minHeight = 240 }: Props) {
  const theme = useChartTheme();
  const resolved = useMemo(() => resolveChart(config, data, theme.palette.length), [config, data, theme.palette.length]);
  const option = useMemo(
    () => (resolved.ok && isDrawn(resolved.value) ? compileChart(resolved.value, theme) : null),
    [resolved, theme],
  );

  if (!resolved.ok) {
    return <ChartProblems problems={resolved.problems} />;
  }
  const chart = resolved.value;
  const fill = height === 'fill';
  return (
    <Stack gap="xs" h={fill ? '100%' : undefined}>
      {chart.warnings.map((warning) => (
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
          ) : chart.type === 'ab-test' ? (
            <AbTestChart chart={chart} />
          ) : (
            <LazyEChart option={option!} label={describe(chart)} />
          )}
        </Box>
      </Box>
    </Stack>
  );
});

/** Whether ECharts draws all of a chart. */
const isDrawn = (chart: ResolvedChart): chart is DrawnChart =>
  chart.type !== 'table' && chart.type !== 'matrix' && chart.type !== 'ab-test';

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

function describe(chart: DrawnChart): string {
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
  return `${title}A ${types} chart of ${names} by ${config.x.label ?? config.x.column}, with ${size}.`;
}
