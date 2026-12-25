import { Anchor, Box, Paper, Text, Tooltip } from '@mantine/core';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Link } from 'react-router';

import { useAppDispatch, useAppSelector } from '../../store';
import { ChartBody, openConfig } from '../dashboards/DashboardBox';
import { textOptions } from '../filters/options';
import type { ChartFilter } from '../query/querySlice';
import { chartRunDropped, fixedInWords, type DocumentChart, type FixedValue } from './documentSlice';
import { asOneParagraph } from './editor/caption';
import { ValueChips } from './ValueChips';

const Markdown = lazy(() => import('../../components/Markdown'));

/** How far from the screen a chart starts to run, so it's often ready by the time it's scrolled to. */
const nearMargin = '600px 0px';

interface Props {
  chart: DocumentChart;
  /** The row's height, in pixels, which the chart's box takes. */
  height: number;
  /** Called once, when the chart first comes near the screen. */
  onNear: (chartId: string) => void;
  /** In place of the caption as it reads, such as the editor for it. */
  caption?: ReactNode;
  /** Where its title goes, to open it in the chart editor, if it does. */
  to?: string;
  /** While editing: the values chosen for its filters. Reading, they show in words and can't change. */
  onValues?: (values: FixedValue[]) => void;
}

/**
 * A chart in a document: its title, the values fixed for it in words, the
 * chart, and its caption. Readers can't change the values: they're part of
 * what the document says.
 */
export function ChartFigure({ chart, height, onNear, caption, to, onValues }: Props) {
  const run = useAppSelector((s) => s.document.runs[chart.id]);
  const config = useMemo(() => openConfig(chart.config), [chart.config]);
  const fixed = fixedInWords(chart);
  const box = useRef<HTMLElement>(null);
  const { id, connectionId, sql } = chart;
  // A text filter offers the values its columns hold, read with the chart's SQL.
  const loadOptions = useCallback(
    (filter: ChartFilter) => textOptions(filter.targets.map((target) => ({ connectionId, sql, target }))),
    [connectionId, sql],
  );
  const dispatch = useAppDispatch();
  const documentId = useAppSelector((s) => s.document.id);

  useEffect(() => {
    const element = box.current;
    // A chart with no database doesn't run. Its box says why.
    if (!element || !connectionId) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          onNear(id);
        }
      },
      { rootMargin: nearMargin },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [id, connectionId, onNear]);

  // New values while it's shown, such as the document's new period, make the run out of date: it runs again with them.
  const valuesKey = JSON.stringify(chart.fixedValues);
  const ranWith = useRef(valuesKey);
  useEffect(() => {
    if (ranWith.current === valuesKey || !documentId || !connectionId) {
      return;
    }
    ranWith.current = valuesKey;
    dispatch(chartRunDropped({ documentId, chartId: id }));
    onNear(id);
  }, [valuesKey, documentId, connectionId, id, dispatch, onNear]);

  return (
    <Box
      component="figure"
      ref={box}
      m={0}
      // An empty caption being written floats under the chart itself, whatever is beside it.
      pos="relative"
      aria-label={chart.title}
      data-chart-id={chart.id}
    >
      <Paper
        withBorder
        p="sm"
        h={height}
        style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      >
        <Text fw={600} size="sm" truncate="end" title={chart.title}>
          {to ? (
            // A title first, in the text's color, and a link on hover, as on a dashboard.
            <Anchor component={Link} to={to} c="inherit" underline="hover" inherit>
              {chart.title}
            </Anchor>
          ) : (
            chart.title
          )}
        </Text>
        {chart.description && (
          <Tooltip label={chart.description} multiline maw={360} openDelay={300} withinPortal>
            <Text size="xs" c="dimmed" lineClamp={2}>
              {chart.description}
            </Text>
          </Tooltip>
        )}
        {onValues ? (
          <ValueChips
            label="Values for the chart’s filters"
            filters={chart.filters}
            values={chart.fixedValues}
            unset="As written"
            loadOptions={loadOptions}
            onChange={onValues}
            offerFixed
          />
        ) : (
          fixed && (
            <Text size="xs" c="dimmed" truncate="end" title={fixed}>
              {fixed}
            </Text>
          )
        )}
        {/* The chart takes the rest of the box. */}
        <Box pos="relative" flex={1} mt="xs" mih={0}>
          <Box pos="absolute" inset={0}>
            {/* Until it comes near, it isn't loading: it waits, quietly. */}
            {run || !connectionId || !config.ok ? (
              <ChartBody
                title={chart.title}
                config={config}
                run={run}
                connectionId={connectionId}
                noDatabase="This chart’s database connection was deleted. Edit the document to choose another."
              />
            ) : null}
          </Box>
        </Box>
      </Paper>
      {caption ?? (chart.caption && (
        <Text component="figcaption" size="sm" c="dimmed" mt="xs">
          <Suspense fallback={chart.caption}>
            <Markdown text={asOneParagraph(chart.caption)} inline />
          </Suspense>
        </Text>
      ))}
    </Box>
  );
}
