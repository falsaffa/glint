import { Center, Text } from '@mantine/core';
import { createSelector } from '@reduxjs/toolkit';
import { useCallback, useEffect, useMemo, type ReactNode } from 'react';

import { AnalyzePanel } from '../../charts/analyze/AnalyzePanel';
import { analyzeControls, analyzeSettings } from '../../charts/analyze/kept';
import { ChartEditor } from '../../charts/ChartEditor';
import { ChartPreview } from '../../charts/ChartPreview';
import { checkDraft, draftFromConfig, type ChartDraft } from '../../charts/draft';
import { suggestOrTable } from '../../charts/suggest';
import { useAppDispatch, useAppSelector, type RootState } from '../../store';
import { analyzeChanged, chartEdited, datesMarked } from './querySlice';

/*
 * The two halves of the chart view: the editor beside the SQL, and the chart
 * below it. Load them lazily, since most of the chart code comes with them.
 */

/** The current result and its chart, worked out once for both halves. */
const selectChart = createSelector(
  [
    (state: RootState) => (state.query.outcome?.kind === 'result' ? state.query.outcome.result : null),
    (state: RootState) => state.query.chart,
  ],
  (data, edited) => {
    if (!data) {
      return { data, chart: null };
    }
    const draft = edited ?? draftFromConfig(suggestOrTable(data));
    return { data, chart: { draft, checked: checkDraft(draft, data) } };
  },
);

export function QueryChartEditor() {
  const dispatch = useAppDispatch();
  const { data, chart } = useAppSelector(selectChart);
  const change = useCallback((draft: ChartDraft) => dispatch(chartEdited(draft)), [dispatch]);

  if (!data || !chart) {
    return <Message>Run a query to set up its chart.</Message>;
  }
  return (
    <ChartEditor
      draft={chart.draft}
      data={data}
      problems={chart.checked.problems}
      onChange={change}
      withJson={false}
    />
  );
}

/** The chart, with the lines it keeps, or while Analyze is open, those chosen there. */
export function QueryChart({ analyzing, canKeep }: { analyzing: boolean; canKeep: boolean }) {
  const { data, chart } = useAppSelector(selectChart);
  const { analyze: chosen, marked } = useAppSelector((state) => state.query);
  const timeZone = useTimeZone();
  const config = chart?.checked.drawable?.config;
  const analyze = useMemo(
    () => (analyzing && config ? { settings: analyzeSettings(config, chosen, canKeep), marked } : null),
    [analyzing, config, chosen, canKeep, marked],
  );
  if (data?.rows.length === 0) {
    return <Message>The query returned no rows, so there’s nothing to draw.</Message>;
  }
  if (chart) {
    return <ChartPreview checked={chart.checked} height="fill" analyze={analyze} timeZone={timeZone} />;
  }
  return <Message>Run a query to see its chart.</Message>;
}

/** The time zone of the chart's database. Someone who can only view the chart may not see it. */
function useTimeZone() {
  return useAppSelector(
    ({ connections, query }) =>
      connections.items?.find(({ id }) => id === (query.ranOn ?? query.connectionId))?.timeZone,
  );
}

/** What the chart's values say. It works on the results already on the page. */
export function QueryAnalysis({ canKeep }: { canKeep: boolean }) {
  const dispatch = useAppDispatch();
  const { data, chart } = useAppSelector(selectChart);
  const { analyze: chosen, marked } = useAppSelector((state) => state.query);
  const timeZone = useTimeZone();
  useEffect(() => () => void dispatch(datesMarked(null)), [dispatch]);

  if (!data || !chart) {
    return <Message>Run a query to analyze its chart.</Message>;
  }
  const { drawable } = chart.checked;
  if (!drawable) {
    return <Message>Fix the chart under Visualization to analyze it.</Message>;
  }
  return (
    <AnalyzePanel
      {...drawable}
      {...analyzeControls(
        drawable.config,
        chosen,
        (settings) => dispatch(analyzeChanged(settings)),
        canKeep ? (config) => dispatch(chartEdited(draftFromConfig(config))) : null,
      )}
      timeZone={timeZone}
      marked={marked}
      onMark={(span) => dispatch(datesMarked(span))}
    />
  );
}

function Message({ children }: { children: ReactNode }) {
  return (
    <Center h="100%">
      <Text c="dimmed">{children}</Text>
    </Center>
  );
}
