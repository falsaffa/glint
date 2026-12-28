import { Code, ConnectError } from '@connectrpc/connect';
import { Button, CheckIcon, Group, List, Menu, Modal, Stack, Text, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';

import { dashboardClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { AddToDocumentDialog } from '../documents/AddToDocumentDialog';
import { cantCopy } from '../documents/documentSlice';
import { chartFromEditor } from '../documents/fromEditor';
import { kindToProto } from '../filters/value';
import { atLeast } from '../folders/foldersSlice';
import { newChartStarted } from '../query/querySlice';
import { SaveDialog } from '../query/SaveControls';
import { readyToSave } from '../query/saving';
import { useAppDispatch, useAppSelector, useAppStore, type RootState } from '../../store';
import { dashboardChartSaved, fromMessage, type Dashboard } from './dashboardSlice';

type Dialog = 'new' | 'unlink' | 'gone' | 'document' | { error: string } | null;

/** The dashboard filters that would no longer change the chart, by name, with its filters as they are in the editor. */
export function linksLost({ query }: RootState, dashboard: Dashboard, chartId: string): string[] {
  const kinds = new Map(query.filters.list.map((f) => [f.id, f.kind]));
  return dashboard.filters
    .filter((f) => f.links.some((l) => l.chartId === chartId && kinds.get(l.filterId) !== f.kind))
    .map((f) => f.name.trim() || 'Untitled filter');
}

interface Props {
  dashboard: Dashboard;
  chartId: string;
  connectionId: string | null;
  /** Why it can't be saved yet, if it can't, such as not having run since the SQL changed. */
  blocked: string | null;
  /** The user can't query its database, so can't make a new chart on it. */
  locked: boolean;
}

/**
 * Save as a new chart…, and for someone who can edit the dashboard, Save to the
 * dashboard, for one of its charts opened apart from edit mode.
 */
export function OpenedChartControls({ dashboard, chartId, connectionId, blocked, locked }: Props) {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const lost = useAppSelector((state) => linksLost(state, dashboard, chartId));
  const canEdit = atLeast(dashboard.access, 'editor');
  const newBlocked =
    blocked ??
    (locked
      ? 'You can’t query this chart’s database, so it can’t be a new chart. Ask an admin for Can query on it.'
      : null);

  async function saveToDashboard() {
    const state = store.getState();
    const ready = readyToSave(state, connectionId);
    if (blocked || !ready.ok) {
      return;
    }
    setBusy(true);
    try {
      const { query } = state;
      const { dashboard: saved } = await dashboardClient.updateDashboardChart({
        dashboardId: dashboard.id,
        chart: {
          id: chartId,
          title: query.name.trim(),
          description: query.description.trim(),
          connectionId: connectionId ?? '',
          query: query.sql,
          config: ready.input.config,
          filters: query.filters.list.map(({ id, name, kind, targets }) => ({
            id,
            name: name.trim(),
            kind: kindToProto(kind),
            targets,
          })),
        },
      });
      dispatch(dashboardChartSaved({ dashboard: fromMessage(saved!), chartId }));
      notifications.show({
        title: 'Saved to the dashboard',
        message: query.name.trim(),
        color: 'green',
        icon: <CheckIcon size={12} />,
      });
      // The editor is done with it, so leaving asks nothing.
      dispatch(newChartStarted());
      void navigate(`/dashboards/${dashboard.id}`);
    } catch (failure) {
      setBusy(false);
      setDialog(ConnectError.from(failure).code === Code.NotFound ? 'gone' : { error: errorMessage(failure) });
    }
  }

  // Dropping a dashboard filter's link is said first.
  const toDashboard = () => {
    if (blocked) {
      return;
    }
    if (lost.length > 0) {
      setDialog('unlink');
    } else {
      void saveToDashboard();
    }
  };

  const close = () => setDialog(null);
  // A document's chart is its own copy, which needs its database to be queried.
  const documentBlocked = blocked ?? (locked ? cantCopy : null);
  const toDocument = (
    <Tooltip label={documentBlocked} disabled={!documentBlocked} position="left">
      <Menu.Item disabled={documentBlocked !== null} onClick={() => setDialog('document')}>
        Add to a document…
      </Menu.Item>
    </Tooltip>
  );
  const more = (items: ReactNode) => (
    <Menu position="bottom-end">
      <Menu.Target>
        <Button px={8} aria-label="More ways to save" disabled={busy}>
          ▾
        </Button>
      </Menu.Target>
      <Menu.Dropdown>{items}</Menu.Dropdown>
    </Menu>
  );
  const saveNew = (
    <Button.Group>
      <Tooltip label={newBlocked} disabled={!newBlocked}>
        {/* Looks disabled but still takes the pointer, so the tooltip says why. */}
        <Button
          data-disabled={newBlocked !== null || undefined}
          aria-disabled={newBlocked !== null}
          onClick={() => newBlocked === null && setDialog('new')}
        >
          Save as a new chart…
        </Button>
      </Tooltip>
      {more(toDocument)}
    </Button.Group>
  );
  return (
    <>
      {canEdit ? (
        <Button.Group>
          <Tooltip label={blocked} disabled={!blocked}>
            <Button
              loading={busy}
              data-disabled={blocked !== null || undefined}
              aria-disabled={blocked !== null}
              onClick={toDashboard}
            >
              Save to the dashboard
            </Button>
          </Tooltip>
          {more(
            <>
              <Tooltip label={newBlocked} disabled={!newBlocked} position="left">
                <Menu.Item disabled={newBlocked !== null} onClick={() => setDialog('new')}>
                  Save as a new chart…
                </Menu.Item>
              </Tooltip>
              {toDocument}
            </>,
          )}
        </Button.Group>
      ) : (
        saveNew
      )}
      {dialog === 'document' && <AddToDocumentDialog chart={() => chartFromEditor(store.getState())} onClose={close} />}
      {dialog === 'new' && (
        <SaveDialog copy={false} title="Save as a new chart" connectionId={connectionId} onClose={close} />
      )}
      {dialog === 'unlink' && (
        <Modal opened onClose={close} title="Save to the dashboard?">
          <Stack>
            <Text size="sm">
              The chart no longer has the filters these dashboard filters change, so they won’t change it any more:
            </Text>
            <List size="sm">
              {lost.map((name) => (
                <List.Item key={name}>{name}</List.Item>
              ))}
            </List>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Cancel
              </Button>
              <Button
                loading={busy}
                onClick={() => {
                  void saveToDashboard();
                }}
              >
                Save to the dashboard
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
      {dialog === 'gone' && (
        <Modal opened onClose={close} title="This chart isn’t on the dashboard any more">
          <Stack>
            <Text size="sm">
              Someone removed it from the dashboard since you opened it, so it can’t be saved there. Save it as a new
              chart instead, so that nothing is lost.
            </Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Cancel
              </Button>
              <Tooltip label={newBlocked} disabled={!newBlocked}>
                <Button
                  data-disabled={newBlocked !== null || undefined}
                  aria-disabled={newBlocked !== null}
                  onClick={() => newBlocked === null && setDialog('new')}
                >
                  Save as a new chart…
                </Button>
              </Tooltip>
            </Group>
          </Stack>
        </Modal>
      )}
      {dialog !== null && typeof dialog === 'object' && (
        <Modal opened onClose={close} title="The chart wasn’t saved">
          <Stack>
            <Callout kind="error">{dialog.error}</Callout>
            <Group justify="flex-end">
              <Button onClick={close}>OK</Button>
            </Group>
          </Stack>
        </Modal>
      )}
    </>
  );
}
