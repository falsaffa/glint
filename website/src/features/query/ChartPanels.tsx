import { Alert, Button, Center, Stack, Text, Tooltip } from '@mantine/core';
import { createSelector } from '@reduxjs/toolkit';
import { useCallback, useMemo, type ReactNode } from 'react';

import { AnalyzePanel } from '../../charts/analyze/AnalyzePanel';
import { analyzeControls, analyzeSettings } from '../../charts/analyze/kept';
import { ChartEditor } from '../../charts/ChartEditor';
import { ChartPreview } from '../../charts/ChartPreview';
import { checkDraft, draftFromConfig, type ChartDraft } from '../../charts/draft';
import type { ChartConfig, DistributionChartConfig } from '../../charts/config';
import { suggestOrTable } from '../../charts/suggest';
import { useAppDispatch, useAppSelector, type RootState } from '../../store';
import type { Connection } from '../connections/connectionsSlice';
import { countInSql } from './countInSql';
import { analyzeChanged, chartEdited, sqlCounted } from './querySlice';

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
      return { data, chart: null, cutOff: null };
    }
    const draft = edited ?? draftFromConfig(suggestOrTable(data));
    const checked = checkDraft(draft, data);
    const config = checked.drawable?.config;
    // The callout says it's cut off, with a way to fix it, so the chart needn't.
    const cutOff =
      data.truncated && config?.type === 'distribution'
        ? { config, checked: checkDraft(draft, { ...data, truncated: false }) }
        : null;
    return { data, chart: { draft, checked }, cutOff };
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

/** SQL that can change here, and run. */
export interface EditableSql {
  /** The kind of database it's for. */
  kind: Connection['kind'];
  onRun: () => void;
}

interface QueryChartProps {
  /** Whether Analyze is open, which draws what's chosen there. */
  analyzing: boolean;
  /** In the editor, which can keep lines from Analyze and mark highlights on the chart. */
  canKeep: boolean;
  /** Without SQL that can change, there's no offer to count in it. */
  editable?: EditableSql;
}

/** The chart, with the lines it keeps, or while Analyze is open, those chosen there. */
export function QueryChart({ analyzing, canKeep, editable }: QueryChartProps) {
  const dispatch = useAppDispatch();
  const { data, chart, cutOff } = useAppSelector(selectChart);
  const change = useCallback((next: ChartConfig) => dispatch(chartEdited(draftFromConfig(next))), [dispatch]);
  const chosen = useAppSelector((state) => state.query.analyze);
  const timeZone = useTimeZone();
  const config = chart?.checked.drawable?.config;
  const analyze = useMemo(
    () => (analyzing && config ? analyzeSettings(config, chosen, canKeep) : null),
    [analyzing, config, chosen, canKeep],
  );
  if (data?.rows.length === 0) {
    return <Message>The query returned no rows, so there’s nothing to draw.</Message>;
  }
  if (data && cutOff && editable) {
    return (
      <Stack gap="sm" h="100%">
        <CountInSql config={cutOff.config} rows={data.rows.length} {...editable} />
        <div style={{ flex: 1, minHeight: 0 }}>
          <ChartPreview checked={cutOff.checked} height="fill" />
        </div>
      </Stack>
    );
  }
  if (chart) {
    return (
      <ChartPreview
        checked={chart.checked}
        height="fill"
        analyze={analyze}
        timeZone={timeZone}
        onChange={canKeep ? change : undefined}
      />
    );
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
  const chosen = useAppSelector((state) => state.query.analyze);
  const timeZone = useTimeZone();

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
    />
  );
}

interface CountInSqlProps extends EditableSql {
  config: DistributionChartConfig;
  rows: number;
}

/**
 * Says that a distribution is only of the first rows, and offers to count all of
 * them in the SQL. That changes the SQL in the editor, where it can be read and
 * undone, so what runs is always what the editor shows.
 */
function CountInSql({ config, rows, kind, onRun }: CountInSqlProps) {
  const dispatch = useAppDispatch();
  const sql = useAppSelector((state) => state.query.sql);
  const ranSql = useAppSelector((state) => (state.query.outcome?.kind === 'result' ? state.query.outcome.sql : null));
  const running = useAppSelector((state) => state.query.running !== null);
  const { column } = config.values;
  const counted = config.counts ? null : countInSql(sql, column, kind);
  const changed = sql !== ranSql;
  const first = rows.toLocaleString();

  if (config.counts) {
    return (
      <Alert color="yellow" title={`This shows only the first ${first} values`}>
        The query returns more different values than Glint loads, so the shape and any percentiles may be wrong. Round
        them in the SQL so that there are fewer, such as with round({column}).
      </Alert>
    );
  }
  return (
    <Alert color="yellow" title={`This shows only the first ${first} rows`}>
      <Stack gap="xs" align="flex-start">
        <Text size="sm">
          The query returns more, so the shape and any percentiles may be wrong.{' '}
          {counted ? 'Counting each value in the SQL covers every row.' : 'To cover every row, count each value in the SQL.'}
        </Text>
        {counted && (
          <Tooltip label="The SQL has changed since it ran. Run it again first." disabled={!changed}>
            <Button
              size="compact-sm"
              // Not the disabled attribute, which would keep the reason from showing.
              data-disabled={changed || undefined}
              aria-disabled={changed || undefined}
              loading={running}
              onClick={(event) => {
                if (changed) {
                  event.preventDefault();
                  return;
                }
                dispatch(sqlCounted({ ...counted, config }));
                onRun();
              }}
            >
              Count in the SQL
            </Button>
          </Tooltip>
        )}
      </Stack>
    </Alert>
  );
}

function Message({ children }: { children: ReactNode }) {
  return (
    <Center h="100%">
      <Text c="dimmed">{children}</Text>
    </Center>
  );
}
