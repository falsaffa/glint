import { Button, Group, Menu, Modal, Stack, Text, Tooltip } from '@mantine/core';
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { ChartIcon, DashboardIcon, DocumentIcon } from '../../components/icons';
import { useAppDispatch, useAppSelector, useAppStore } from '../../store';
import { noQueryableConnection } from '../connections/AddConnection';
import { useConnections } from '../connections/useConnections';
import { NewDashboardDialog } from '../dashboards/NewDashboardDialog';
import { NewDocumentDialog } from '../documents/NewDocumentDialog';
import { useIsAdmin } from '../session/useIsAdmin';
import { hasChanges } from '../query/changes';
import { newChartStarted } from '../query/querySlice';

/** The header's New button: a new chart, dashboard, or document. */
export function NewMenu() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const dashboardFolder = useAppSelector((s) => s.dashboard.saved?.folderId);
  const documentFolder = useAppSelector((s) => s.document.saved?.folderId);
  const [dialog, setDialog] = useState<'dashboard' | 'document' | 'discard' | null>(null);
  // A chart needs a database to query. Admins can add one from the Query page.
  const isAdmin = useIsAdmin();
  const { items } = useConnections();
  const noDatabase = !isAdmin && items !== null && items.length === 0;
  const close = () => setDialog(null);

  const newChart = () => {
    // Elsewhere, leaving the page asks first if anything would be lost.
    if (!pathname.startsWith('/query')) {
      void navigate('/query');
    } else if (hasChanges(store.getState())) {
      setDialog('discard');
    } else {
      dispatch(newChartStarted());
    }
  };

  // Something new goes in the folder being looked at, or beside the dashboard or document open now.
  const here = pathname.startsWith('/browse/')
    ? pathname.split('/')[2]
    : pathname.startsWith('/dashboards/')
      ? dashboardFolder
      : pathname.startsWith('/documents/')
        ? documentFolder
        : undefined;

  return (
    <>
      <Menu position="bottom-end">
        <Menu.Target>
          <Button size="sm" radius="xl" rightSection={<span aria-hidden>▾</span>}>
            New
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          <Tooltip label={noQueryableConnection} disabled={!noDatabase} multiline w={260} position="left">
            <Menu.Item leftSection={<ChartIcon />} onClick={newChart} disabled={noDatabase}>
              Chart
            </Menu.Item>
          </Tooltip>
          <Menu.Item leftSection={<DashboardIcon />} onClick={() => setDialog('dashboard')}>
            Dashboard
          </Menu.Item>
          <Menu.Item leftSection={<DocumentIcon />} onClick={() => setDialog('document')}>
            Document
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      {dialog === 'dashboard' && <NewDashboardDialog folderId={here} onClose={close} />}
      {dialog === 'document' && <NewDocumentDialog folderId={here} onClose={close} />}
      {dialog === 'discard' && (
        <Modal opened onClose={close} title="Start a new chart?">
          <Stack>
            <Text size="sm">This chart isn’t saved, so it will be lost.</Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Stay
              </Button>
              <Button
                color="red"
                onClick={() => {
                  dispatch(newChartStarted());
                  close();
                }}
              >
                Start a new chart
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
    </>
  );
}
