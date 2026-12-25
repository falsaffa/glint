import { ActionIcon, Alert, Button, Card, Group, Loader, Stack, Text, Tooltip } from '@mantine/core';
import { useEffect, useMemo } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { LeaveGuard } from '../../components/LeaveGuard';
import { useAppDispatch, useAppSelector, useAppStore, type RootState } from '../../store';
import { AddConnection } from '../connections/AddConnection';
import { useConnections } from '../connections/useConnections';
import { doneBlocked, editorChanged } from '../dashboards/DashboardChartPage';
import type { FilterChoice } from '../filters/value';
import { Workspace } from '../query/QueryPage';
import { connectionChanged, newChartStarted, ownedChartOpened } from '../query/querySlice';
import { draftFromStored } from '../query/saving';
import { allChartsOf, documentChartChanged, editCancelled, hasDocumentChanges } from './documentSlice';
import { chartFromEditor } from './fromEditor';

/** Whether leaving would lose something: the document's draft, or the chart in the editor. */
const unsaved = (state: RootState) => hasDocumentChanges(state.document) || editorChanged(state);

/**
 * One of a document's charts in the chart editor, at /documents/{id}/charts/{chart id},
 * while the document is being written. Done takes it back to the draft, with
 * the values chosen for its filters, which the document keeps. Cancel leaves
 * it as it was, and a new chart out.
 */
export function DocumentChartPage() {
  const { documentId = '', chartId = '' } = useParams();
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const navigate = useNavigate();
  const draft = useAppSelector((s) => (s.document.id === documentId ? s.document.draft : null));
  const editing = useAppSelector((s) => s.query.editing);
  const connectionId = useAppSelector((s) => s.query.connectionId);
  const blocked = useAppSelector((s) => doneBlocked(s, 'document'));
  const { items, error } = useConnections();

  const chart = draft ? (allChartsOf(draft).find((c) => c.id === chartId) ?? null) : null;
  const open =
    editing?.owner.kind === 'document' && editing.owner.id === documentId && editing.chartId === chartId && !editing.opened;
  const config = chart?.config;
  const fresh = chart?.pending === true;
  const problem = useMemo(() => (config === undefined || fresh ? null : draftFromStored(config)), [config, fresh]);

  // Puts the chart in the editor once, with the results the document has for it.
  useEffect(() => {
    if (open || !chart || items === null || problem?.ok === false) {
      return;
    }
    const run = store.getState().document.runs[chart.id];
    const values: Record<string, FilterChoice> = {};
    for (const { filterId, value } of chart.fixedValues) {
      values[filterId] = value;
    }
    dispatch(
      ownedChartOpened({
        owner: { kind: 'document', id: documentId },
        chartId,
        name: chart.title,
        description: chart.description,
        // A new chart starts on the first database.
        connectionId: fresh ? (items[0]?.id ?? null) : chart.connectionId,
        sql: chart.sql,
        draft: problem?.ok ? problem.draft : null,
        // The document ran it with its values, as the editor starts.
        result: run?.kind === 'result' ? run.result : null,
        filters: chart.filters,
        values,
        fresh,
      }),
    );
  }, [open, chart, items, problem, fresh, chartId, documentId, store, dispatch]);

  const back = () => {
    void navigate(`/documents/${documentId}`);
    dispatch(newChartStarted());
  };
  const done = () => {
    const state = store.getState();
    const { query } = state;
    const made = chartFromEditor(state);
    if (doneBlocked(state, 'document') || !made || query.outcome?.kind !== 'result') {
      return;
    }
    dispatch(
      documentChartChanged({
        chartId,
        ...made,
        // With values, the result may be from before the last one was chosen, so the chart runs again in the document.
        result: made.fixedValues.length === 0 ? query.outcome.result : null,
      }),
    );
    back();
  };

  if (!draft) {
    return (
      <Alert color="yellow" title="A document’s chart is changed by editing the document" maw={560}>
        <Stack align="flex-start" gap="sm">
          <Text size="sm">Open the document and choose Edit to change its charts.</Text>
          <Button component={Link} to={`/documents/${documentId}`} variant="default" size="xs">
            Open the document
          </Button>
        </Stack>
      </Alert>
    );
  }
  if (!chart) {
    return (
      <Alert color="yellow" title="This chart isn’t in the document any more" maw={560}>
        <Button component={Link} to={`/documents/${documentId}`} variant="default" size="xs">
          Back to the document
        </Button>
      </Alert>
    );
  }
  if (problem && !problem.ok) {
    return (
      <Alert color="red" title="This chart can’t be opened" maw={560}>
        {problem.message}
      </Alert>
    );
  }
  if (items === null || !open) {
    return error ? <Alert color="red">{error}</Alert> : <Loader aria-label="Opening the chart" />;
  }
  const locked = chart.canQuery === false && chart.connectionId !== null;
  if (items.length === 0 && !locked) {
    return (
      <Card withBorder maw={560}>
        <Stack align="flex-start">
          <Text>Connect a database to make a chart.</Text>
          <AddConnection />
        </Stack>
      </Card>
    );
  }
  return (
    <>
      <LeaveGuard
        unsaved={unsaved}
        within={`/documents/${documentId}`}
        what="this document"
        onLeave={() => {
          dispatch(editCancelled());
          dispatch(newChartStarted());
        }}
      />
      <Workspace
        connection={items.find((c) => c.id === connectionId) ?? null}
        connections={items}
        onConnectionChange={(id) => dispatch(connectionChanged(id))}
        locked={locked}
        above={
          <Group gap={6} wrap="nowrap" mb={-6}>
            <Tooltip label="Back to the document">
              <ActionIcon variant="subtle" color="gray" size="sm" aria-label="Back to the document" onClick={back}>
                <span aria-hidden>←</span>
              </ActionIcon>
            </Tooltip>
            <Text size="sm" c="dimmed" truncate>
              Editing document: {draft.name.trim() || 'Untitled document'} · Values chosen for its filters here are kept
              in the document.
            </Text>
          </Group>
        }
        dashboardControls={
          <Group gap="xs" wrap="nowrap">
            <Button variant="default" onClick={back}>
              Cancel
            </Button>
            <Tooltip label={blocked} disabled={!blocked}>
              {/* Looks disabled but still takes the pointer, so the tooltip says why. */}
              <Button data-disabled={blocked !== null || undefined} aria-disabled={blocked !== null} onClick={done}>
                Done
              </Button>
            </Tooltip>
          </Group>
        }
      />
    </>
  );
}
