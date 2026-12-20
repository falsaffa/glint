import { Button, Center, Text } from '@mantine/core';
import { useCallback, useMemo } from 'react';

import ChartBuilder from '../../charts/ChartBuilder';
import { draftFromConfig, type ChartDraft } from '../../charts/draft';
import { suggestConfig } from '../../charts/suggest';
import { useAppDispatch, useAppSelector } from '../../store';
import { chartEdited, chartReset, type QueryResult } from './querySlice';

/** Charts query results. Load it lazily, since most of the chart code comes with it. */
export default function ChartPanel({ result }: { result: QueryResult }) {
  const dispatch = useAppDispatch();
  const edited = useAppSelector((state) => state.query.chart);
  const suggested = useMemo(() => {
    const config = suggestConfig(result);
    return config && draftFromConfig(config);
  }, [result]);
  const change = useCallback((draft: ChartDraft) => dispatch(chartEdited(draft)), [dispatch]);

  if (result.rows.length === 0) {
    return <Message>The query returned no rows, so there&apos;s nothing to draw.</Message>;
  }
  const draft = edited ?? suggested;
  if (!draft) {
    return <Message>A chart needs a numeric column, and another column for the X axis.</Message>;
  }
  return (
    <ChartBuilder
      draft={draft}
      data={result}
      onChange={change}
      actions={
        edited &&
        suggested && (
          <Button size="xs" variant="default" onClick={() => dispatch(chartReset())}>
            Start over
          </Button>
        )
      }
    />
  );
}

function Message({ children }: { children: React.ReactNode }) {
  return (
    <Center h="100%">
      <Text c="dimmed">{children}</Text>
    </Center>
  );
}
