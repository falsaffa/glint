import { Button, Group, Menu, Modal, Stack, Text, Tooltip } from '@mantine/core';
import { useState, type ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { ChartIcon, DashboardIcon, DocumentIcon } from '../../components/icons';
import { useAppDispatch, useAppStore } from '../../store';
import { noQueryableConnection } from '../connections/AddConnection';
import { useConnections } from '../connections/useConnections';
import { NewDashboardDialog } from '../dashboards/NewDashboardDialog';
import { NewDocumentDialog } from '../documents/NewDocumentDialog';
import { hasChanges } from '../query/changes';
import { newChartStarted } from '../query/querySlice';
import { useIsAdmin } from '../session/useIsAdmin';

/** Why New is off in a folder that the user can only view, or see on the way to others. */
export const cannotCreateHere = 'You don’t have access to create anything in this folder.';

interface Props {
  /** The folder to suggest for what's made. Without one, or if nothing can be added to it, My Folder. */
  folderId?: string | null;
  /** The button that opens the menu. It takes the props and the ref that Menu.Target gives it. */
  children: ReactElement;
}

/** The menu of what can be made: a chart, a dashboard, or a document. */
export function NewItemMenu({ folderId, children }: Props) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const [dialog, setDialog] = useState<'dashboard' | 'document' | 'discard' | null>(null);
  // A chart needs a database to query. Admins can add one from the Query page.
  const isAdmin = useIsAdmin();
  const { items } = useConnections();
  const noDatabase = !isAdmin && items !== null && items.length === 0;
  const close = () => setDialog(null);

  const newChart = () => {
    // Elsewhere, leaving the page asks first if anything would be lost.
    if (!pathname.startsWith('/query')) {
      // A chart gets its folder when it's saved, so the page's address remembers which to suggest.
      void navigate('/query', { state: { folderId } });
    } else if (hasChanges(store.getState())) {
      setDialog('discard');
    } else {
      dispatch(newChartStarted());
    }
  };

  return (
    <>
      <Menu position="bottom-end">
        <Menu.Target>{children}</Menu.Target>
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
      {dialog === 'dashboard' && <NewDashboardDialog folderId={folderId} onClose={close} />}
      {dialog === 'document' && <NewDocumentDialog folderId={folderId} onClose={close} />}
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
