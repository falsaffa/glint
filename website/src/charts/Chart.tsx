import { Alert, Box, List, Stack } from '@mantine/core';
import { memo, useMemo } from 'react';

import { AbTestChart } from './AbTestChart';
import type { AnalyzeSettings } from './analyze/analysis';
import { hourNow } from './analyze/clock';
import { keptSettings } from './analyze/kept';
import { makeOverlay, type Overlay } from './analyze/overlay';
import { makeRequest } from './analyze/request';
import { useAnalysis } from './analyze/useAnalysis';
import { describeMissingLines } from './analyze/words';
import { useChartTheme } from './ChartColorsProvider';
import { compileChart, placeOnChart, type ChartPlace } from './compile';
import type { ChartConfig } from './config';
import { LazyEChart } from './LazyEChart';
import type { PointerHandlers } from './EChart';
import { resolveChart, type ChartData, type DrawnChart, type ResolvedChart, type ResolvedSeriesChart } from './resolve';
import { NumberChart } from './NumberChart';
import { MatrixChart, TableChart } from './TableChart';
import { formatPath, type Problem } from './validate';

interface Props {
  config: ChartConfig;
  data: ChartData;
  /** In pixels, or "fill" to take the height of the parent, warnings included. */
  height?: number | 'fill';
  /** The least height to fill, in pixels. */
  minHeight?: number;
  /**
   * What to draw of an analysis, while Analyze is open. Otherwise, it's what the
   * chart keeps. Keep it the same between renders, such as with useMemo.
   */
  analyze?: AnalyzeSettings | null;
  /** The time zone of the chart's database, if it's known, to tell which day isn't over. */
  timeZone?: string;
  /** What the pointer does on a bar or line chart that can be marked on, as in the editor. */
  pointer?: ChartPointer;
  /** Draws changes at once, as while a band follows a drag. */
  still?: boolean;
}

/** What the pointer does on a series chart, in the chart's own terms. */
export interface ChartPointer {
  /** While marking, the chart's tooltip and zoom pause, and a drag reports where it goes. */
  marking: boolean;
  onDrag: (stage: 'start' | 'move' | 'end', at: ChartPlace, chart: ResolvedSeriesChart) => void;
  /** A click while not marking. */
  onClick: (at: ChartPlace, chart: ResolvedSeriesChart) => void;
}

/** Draws a chart from its config and data, or explains why it can't. */
export const Chart = memo(function Chart({
  config,
  data,
  height = 420,
  minHeight = 240,
  analyze = null,
  timeZone,
  pointer,
  still,
}: Props) {
  const theme = useChartTheme();
  const resolved = useMemo(() => resolveChart(config, data, theme.palette.length), [config, data, theme.palette.length]);
  // The lines appear once they're worked out. Until then, the chart is drawn without them.
  const settings = analyze ?? keptSettings(config);
  const { show } = settings ?? {};
  const exactly = !analyze;
  const now = hourNow(timeZone);
  const request = useMemo(() => {
    if (!settings || config.type !== 'series' || settings.show.length === 0) {
      return null;
    }
    return makeRequest(config, data, now, settings, exactly);
  }, [config, data, now, settings, exactly]);
  const state = useAnalysis(request);
  const analysis = state?.status === 'done' ? state.analysis : null;
  const overlay = useMemo(
    () =>
      analysis && show && resolved.ok && resolved.value.type === 'series'
        ? makeOverlay(resolved.value, analysis, show)
        : null,
    [analysis, show, resolved],
  );
  const option = useMemo(
    () => (resolved.ok && isDrawn(resolved.value) ? compileChart(resolved.value, theme, overlay) : null),
    [resolved, theme, overlay],
  );
  const handlers = useMemo((): PointerHandlers | undefined => {
    if (!pointer || !resolved.ok || resolved.value.type !== 'series') {
      return undefined;
    }
    const chart = resolved.value;
    return {
      marking: pointer.marking,
      onDrag: (stage, raw) => {
        const place = placeOnChart(chart, raw);
        if (place) {
          pointer.onDrag(stage, place, chart);
        }
      },
      onClick: (raw) => {
        const place = placeOnChart(chart, raw);
        if (place) {
          pointer.onClick(place, chart);
        }
      },
    };
  }, [pointer, resolved]);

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
          ) : chart.type === 'ab-test' ? (
            <AbTestChart chart={chart} />
          ) : chart.type === 'number' ? (
            <NumberChart chart={chart} />
          ) : (
            <LazyEChart option={option!} label={describe(chart, overlay)} pointer={handlers} still={still} />
          )}
        </Box>
      </Box>
    </Stack>
  );
});

/** Whether ECharts draws all of a chart. */
const isDrawn = (chart: ResolvedChart): chart is DrawnChart =>
  chart.type !== 'table' && chart.type !== 'matrix' && chart.type !== 'ab-test' && chart.type !== 'number';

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
  return `${title}A ${types} chart of ${names} by ${config.x.label ?? config.x.column}, with ${size}.${added}${highlighted(chart)}`;
}

/** Names the highlights drawn on a chart, such as " It highlights Spring promotion and 2 more parts." */
function highlighted({ highlights: { placed } }: Extract<DrawnChart, { type: 'series' }>): string {
  const named = placed.map(({ label }) => label).filter((label) => label !== '');
  const others = placed.length - named.length;
  const parts = others === 0 ? named : [...named, `${others === 1 ? 'one' : others}${named.length > 0 ? ' more' : ''} ${others === 1 ? 'part' : 'parts'}`];
  return parts.length > 0 ? ` It highlights ${new Intl.ListFormat('en').format(parts)}.` : '';
}
