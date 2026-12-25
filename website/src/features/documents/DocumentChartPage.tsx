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
import { useRole } from '../session/useRole';
import {
  allChartsOf,
  documentChartChanged,
  editCancelled,
  hasDocumentChanges,
  openDocument,
  runDocumentChart,
  startingAtPeriod,
} from './documentSlice';
import { chartFromEditor } from './fromEditor';
import { OpenedChartControls } from './OpenedChartControls';
import { ValueNotes } from './ValueNotes';

/** Whether leaving would lose something: the document's draft, or the chart in the editor. */
const unsaved = (state: RootState) => hasDocumentChanges(state.document) || editorChanged(state);

/**
 * One of a document's charts in the chart editor, at /documents/{id}/charts/{chart id}.
 *
 * While the document is being written, Done takes it back to the draft, with
 * the values chosen for its filters, which the document keeps. Cancel leaves
 * it as it was, and a new chart out. Otherwise it was opened from the document
 * as it reads, to look further, such as at other days: it's saved on its own,
 * as a new chart or back into the document.
 */
export function DocumentChartPage() {
  const { documentId = '', chartId = '' } = useParams();
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const navigate = useNavigate();
  const draft = useAppSelector((s) => (s.document.id === documentId ? s.document.draft : null));
  const saved = useAppSelector((s) => (s.document.id === documentId ? s.document.saved : null));
  const loadError = useAppSelector((s) => (s.document.id === documentId ? s.document.error : null));
  // Without the document's draft, it's opened on its own, from the document as saved.
  const opened = draft === null;
  const source = draft ?? saved;
  const editing = useAppSelector((s) => s.query.editing);
  const connectionId = useAppSelector((s) => s.query.connectionId);
  const blocked = useAppSelector((s) => doneBlocked(s, 'document'));
  const { items, error } = useConnections();
  const role = useRole();

  const chart = source ? (allChartsOf(source).find((c) => c.id === chartId) ?? null) : null;
  const run = useAppSelector((s) => (chart ? s.document.runs[chart.id] : undefined));
  const open =
    editing?.owner.kind === 'document' &&
    editing.owner.id === documentId &&
    editing.chartId === chartId &&
    editing.opened === opened;
  const config = chart?.config;
  const fresh = chart?.pending === true;
  const problem = useMemo(() => (config === undefined || fresh ? null : draftFromStored(config)), [config, fresh]);

  // An opened chart is the editor's only while it's open, so opening it again starts as the document has it then.
  useEffect(
    () => () => {
      if (store.getState().query.editing?.opened) {
        dispatch(newChartStarted());
      }
    },
    [store, dispatch],
  );

  // Opened from a link or a reload, the document isn't loaded yet. It isn't
  // cancelled on leaving, so that opening it twice, as StrictMode does, opens it once.
  useEffect(() => {
    const { document } = store.getState();
    if (role === 'viewer' || (document.id === documentId && (document.draft || document.saved || document.opening))) {
      return;
    }
    void dispatch(openDocument(documentId));
  }, [documentId, role, store, dispatch]);

  // Opened on its own, it starts as the document shows it, so a chart the document hasn't run yet runs first.
  const ranOrRunning = run !== undefined;
  useEffect(() => {
    if (opened && saved && chart?.connectionId && !ranOrRunning) {
      void dispatch(runDocumentChart({ documentId, chartId: chart.id }));
    }
  }, [opened, saved, chart, ranOrRunning, documentId, dispatch]);
  const settled = !opened || !chart?.connectionId || run?.kind === 'result' || run?.kind === 'failure';

  // Puts the chart in the editor once, with the results the document has for it.
  useEffect(() => {
    if (open || !chart || items === null || problem?.ok === false || !settled) {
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
        opened,
      }),
    );
  }, [open, chart, items, problem, settled, fresh, opened, chartId, documentId, store, dispatch]);

  const back = () => {
    void navigate(`/documents/${documentId}`);
    // An opened chart with changes asks first, and leaving clears the editor.
    if (!(opened && editorChanged(store.getState()))) {
      dispatch(newChartStarted());
    }
  };
  const done = () => {
    const state = store.getState();
    const { query } = state;
    const made = chartFromEditor(state);
    if (doneBlocked(state, 'document') || !made || query.outcome?.kind !== 'result') {
      return;
    }
    // A new chart's one date filter starts at the document's period, unless a value was chosen for it.
    const fixedValues = fresh
      ? startingAtPeriod(made.fields.filters, made.fixedValues, state.document.draft?.period ?? null)
      : made.fixedValues;
    dispatch(
      documentChartChanged({
        chartId,
        fields: made.fields,
        fixedValues,
        // With values, the result may be from before the last one was chosen, so the chart runs again in the document.
        result: fixedValues.length === 0 ? query.outcome.result : null,
      }),
    );
    back();
  };

  // The Viewer role never gets a chart's SQL, so has no editor: the document shows all there is.
  if (role === 'viewer') {
    return (
      <Alert color="yellow" title="This chart is shown in its document" maw={560}>
        <Button component={Link} to={`/documents/${documentId}`} variant="default" size="xs">
          Open the document
        </Button>
      </Alert>
    );
  }
  if (!source) {
    return loadError ? (
      <Alert color="red" title="The document didn’t open" maw={560}>
        {loadError}
      </Alert>
    ) : (
      <Loader aria-label="Opening the chart" />
    );
  }
  if (!chart || (opened && chart.pending)) {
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
  const workspace = {
    connection: items.find((c) => c.id === connectionId) ?? null,
    connections: items,
    onConnectionChange: (id: string) => dispatch(connectionChanged(id)),
    locked,
  };
  const name = source.name.trim() || 'Untitled document';
  if (opened) {
    return (
      <>
        {/* With no draft to keep, going back to the document is leaving too. */}
        <LeaveGuard
          unsaved={editorChanged}
          within={`/documents/${documentId}/charts/${chartId}`}
          what="this chart"
          onLeave={() => dispatch(newChartStarted())}
        />
        <Workspace
          {...workspace}
          above={
            <Text size="sm" c="dimmed" truncate mb={-6}>
              From the document: {name} · Values chosen here change only what you see, until it’s saved.
            </Text>
          }
          dashboardControls={
            <OpenedChartControls
              document={source}
              chartId={chartId}
              connectionId={connectionId}
              blocked={blocked}
              locked={locked}
            />
          }
        />
      </>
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
        {...workspace}
        above={
          <Group gap={6} wrap="nowrap" mb={-6}>
            <Tooltip label="Back to the document">
              <ActionIcon variant="subtle" color="gray" size="sm" aria-label="Back to the document" onClick={back}>
                <span aria-hidden>←</span>
              </ActionIcon>
            </Tooltip>
            <Text size="sm" c="dimmed" truncate>
              Editing document: {name} · Values chosen for its filters here are kept in the document.
            </Text>
          </Group>
        }
        underFilters={ValueNotes}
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
