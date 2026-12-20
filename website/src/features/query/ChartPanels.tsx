import { Button, Center, Text } from '@mantine/core';
import { createSelector } from '@reduxjs/toolkit';
import { useCallback, type ReactNode } from 'react';

import { ChartEditor } from '../../charts/ChartEditor';
import { ChartPreview } from '../../charts/ChartPreview';
import { checkDraft, draftFromConfig, type ChartDraft } from '../../charts/draft';
import { suggestConfig } from '../../charts/suggest';
import { useAppDispatch, useAppSelector, type RootState } from '../../store';
import { chartEdited, chartReset } from './querySlice';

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
    if (!data || data.rows.length === 0) {
      return { data, chart: null };
    }
    const suggested = suggestConfig(data);
    const draft = edited ?? (suggested && draftFromConfig(suggested));
    const canReset = edited !== null && suggested !== null;
    return { data, chart: draft && { draft, canReset, checked: checkDraft(draft, data) } };
  },
);

export function QueryChartEditor() {
  const dispatch = useAppDispatch();
  const { data, chart } = useAppSelector(selectChart);
  const change = useCallback((draft: ChartDraft) => dispatch(chartEdited(draft)), [dispatch]);

  if (!data || !chart) {
    return <Message>{data ? 'There’s no chart to edit.' : 'Run a query to set up its chart.'}</Message>;
  }
  return (
    <ChartEditor
      draft={chart.draft}
      data={data}
      problems={chart.checked.problems}
      onChange={change}
      actions={
        chart.canReset && (
          <Button size="xs" variant="default" onClick={() => dispatch(chartReset())}>
            Start over
          </Button>
        )
      }
    />
  );
}

export function QueryChart() {
  const { data, chart } = useAppSelector(selectChart);
  if (chart) {
    return <ChartPreview checked={chart.checked} height="fill" />;
  }
  return (
    <Message>
      {data?.rows.length === 0
        ? 'The query returned no rows, so there’s nothing to draw.'
        : 'A chart needs a numeric column, and another column for the X axis.'}
    </Message>
  );
}

function Message({ children }: { children: ReactNode }) {
  return (
    <Center h="100%">
      <Text c="dimmed">{children}</Text>
    </Center>
  );
}
