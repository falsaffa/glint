import { Center, Text } from '@mantine/core';
import { createSelector } from '@reduxjs/toolkit';
import { useCallback, type ReactNode } from 'react';

import { AnalyzePanel } from '../../charts/analyze/AnalyzePanel';
import { hourNow } from '../../charts/analyze/clock';
import type { Choices } from '../../charts/analyze/analysis';
import { ChartEditor } from '../../charts/ChartEditor';
import { ChartPreview } from '../../charts/ChartPreview';
import { checkDraft, draftFromConfig, type ChartDraft } from '../../charts/draft';
import { suggestOrTable } from '../../charts/suggest';
import { useAppDispatch, useAppSelector, type RootState } from '../../store';
import { analyzeChosen, chartEdited } from './querySlice';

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

export function QueryChart() {
  const { data, chart } = useAppSelector(selectChart);
  if (data?.rows.length === 0) {
    return <Message>The query returned no rows, so there’s nothing to draw.</Message>;
  }
  if (chart) {
    return <ChartPreview checked={chart.checked} height="fill" />;
  }
  return <Message>Run a query to see its chart.</Message>;
}

/** What the chart's values say. It works on the results already on the page. */
export function QueryAnalysis() {
  const dispatch = useAppDispatch();
  const { data, chart } = useAppSelector(selectChart);
  const choices = useAppSelector((state) => state.query.analyze);
  const change = useCallback((next: Choices) => dispatch(analyzeChosen(next)), [dispatch]);
  // Someone who can only view the chart may not see its database, and so not its time zone.
  const timeZone = useAppSelector(
    ({ connections, query }) =>
      connections.items?.find(({ id }) => id === (query.ranOn ?? query.connectionId))?.timeZone,
  );

  if (!data || !chart) {
    return <Message>Run a query to analyze its chart.</Message>;
  }
  if (!chart.checked.drawable) {
    return <Message>Fix the chart under Visualization to analyze it.</Message>;
  }
  return (
    <AnalyzePanel
      {...chart.checked.drawable}
      now={hourNow(timeZone)}
      choices={choices}
      onChoicesChange={change}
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
