import { Button, Group, Menu, Modal, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { ChartIcon, DashboardIcon } from '../../components/icons';
import { useAppDispatch, useAppSelector, useAppStore } from '../../store';
import { NewDashboardDialog } from '../dashboards/NewDashboardDialog';
import { hasChanges } from '../query/changes';
import { newChartStarted } from '../query/querySlice';

/** The header's New button: a new chart, or a new dashboard. */
export function NewMenu() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const dashboardFolder = useAppSelector((s) => s.dashboard.saved?.folderId);
  const [dialog, setDialog] = useState<'dashboard' | 'discard' | null>(null);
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

  // A new dashboard goes in the folder being looked at, or beside the dashboard open now.
  const here = pathname.startsWith('/browse/')
    ? pathname.split('/')[2]
    : pathname.startsWith('/dashboards/')
      ? dashboardFolder
      : undefined;

  return (
    <>
      <Menu position="bottom-end">
        <Menu.Target>
          <Button size="compact-md" rightSection={<span aria-hidden>▾</span>}>
            New
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item leftSection={<ChartIcon />} onClick={newChart}>
            Chart
          </Menu.Item>
          <Menu.Item leftSection={<DashboardIcon />} onClick={() => setDialog('dashboard')}>
            Dashboard
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      {dialog === 'dashboard' && <NewDashboardDialog folderId={here} onClose={close} />}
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
