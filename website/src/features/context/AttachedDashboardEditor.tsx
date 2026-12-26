import { Button, Group, Modal, Stack, Text, Title } from '@mantine/core';
import { useCallback, useMemo, useReducer, useState } from 'react';

import { chartClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { Connection } from '../connections/connectionsSlice';
import { AddFilterMenu, AddItems, AddMenu, chartsFull, textsFull, type Addition } from '../dashboards/AddItems';
import { DashboardBox } from '../dashboards/DashboardBox';
import { DashboardFilterBar } from '../dashboards/DashboardFilterBar';
import { DashboardGrid, type Handles } from '../dashboards/DashboardGrid';
import {
  chartAdded,
  chartChangedInEditor,
  chartDuplicated,
  chartRemoved,
  dashboardFilterAdded,
  dashboardReducer,
  fieldsOf,
  hasDashboardChanges,
  itemPlaced,
  textAdded,
  type Dashboard,
} from '../dashboards/dashboardSlice';
import { chartItem, textItem, type Item } from '../dashboards/items';
import type { GridBox } from '../dashboards/layout';
import { TextItem } from '../dashboards/TextItem';
import { PickItemDialog } from '../folders/PickItemDialog';
import { stateOf } from './AttachedDashboard';
import { hiddenReason } from './attachments';
import { EntryChartEditor } from './EntryChartEditor';
import { useChartRuns } from './useChartRuns';

interface Props {
  /** The entry's copy, as it is before these changes. */
  dashboard: Dashboard;
  connections: Connection[];
  onUse: (dashboard: Dashboard) => void;
  onCancel: () => void;
}

const noValues = {};

/** An entry's copy of a dashboard on its grid, in the place of the entry's form, which keeps it until it's saved. */
export function AttachedDashboardEditor({ dashboard, connections, onUse, onCancel }: Props) {
  // As the open dashboard's, but apart from it, so that it and its edits stay as they are.
  const [state, dispatch] = useReducer(dashboardReducer, dashboard, (start) => stateOf(start, true));
  const draft = state.draft!;
  const runs = useChartRuns(draft, noValues);
  const [writing, setWriting] = useState<string | null>(null);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  /** The chart in the chart editor. Without an id, it's a new one, which can have a box of the grid to go in. */
  const [charting, setCharting] = useState<{ id: string | null; box: GridBox | null } | null>(null);
  /** Where a saved chart being chosen goes. */
  const [picking, setPicking] = useState<{ box: GridBox | null } | null>(null);
  const [discarding, setDiscarding] = useState(false);

  const { charts, texts, filters } = draft;
  const items = useMemo(() => [...charts.map(chartItem), ...texts.map(textItem)], [charts, texts]);
  const noMoreCharts = chartsFull(draft);
  const noMoreTexts = textsFull(draft);
  const draw = useCallback(
    (item: Item, handles: Handles | null) => {
      if (item.kind === 'text') {
        return (
          <TextItem
            text={item.text}
            handles={handles}
            editing
            writing={writing === item.id}
            onWriting={setWriting}
            duplicateBlocked={noMoreTexts}
            dispatch={dispatch}
          />
        );
      }
      const { chart, id } = item;
      const hidden = hiddenReason(chart);
      return (
        <DashboardBox
          chart={chart}
          run={runs[id]}
          hidden={hidden}
          editing={{
            handles,
            onEdit: hidden ? undefined : () => setCharting({ id, box: null }),
            onDuplicate: () => dispatch(chartDuplicated(id)),
            duplicateBlocked: hidden ?? noMoreCharts,
            onRemove: () => dispatch(chartRemoved(id)),
            linkedTo: filters.filter((f) => f.links.some((l) => l.chartId === id)).map((f) => f.name.trim() || 'Untitled filter'),
          }}
        />
      );
    },
    [writing, runs, filters, noMoreCharts, noMoreTexts],
  );

  if (charting) {
    const chart = charts.find((c) => c.id === charting.id) ?? null;
    return (
      <EntryChartEditor
        chart={chart && { ...chart, connectionId: chart.connectionId ?? '' }}
        startsOn={connections[0]?.id ?? ''}
        connections={connections}
        onCancel={() => setCharting(null)}
        onUse={(made) => {
          dispatch(chartChangedInEditor(charting.id, made, null, charting.box));
          setCharting(null);
        }}
      />
    );
  }

  const add = (what: Addition, box: GridBox | null = null) => {
    if (what === 'new-chart') {
      setCharting({ id: null, box });
    } else if (what === 'copy-chart') {
      setPicking({ box });
    } else {
      const added = textAdded(box);
      dispatch(added);
      setWriting(added.payload.id);
    }
  };
  return (
    <Stack>
      <Group justify="space-between" align="flex-start">
        <div>
          <Title order={2}>{draft.name.trim() || 'Untitled dashboard'}</Title>
          <Text size="sm" c="dimmed">
            The entry’s own copy. Changing it changes no other dashboard.
          </Text>
        </div>
        <Group gap="xs">
          <AddMenu draft={draft} onAdd={(what) => add(what)} returnFocus={writing === null} />
          <AddFilterMenu
            onAdd={(kind) => {
              const added = dashboardFilterAdded(kind);
              dispatch(added);
              setSettingsFor(added.payload.id);
            }}
          />
          <Button variant="default" onClick={() => (hasDashboardChanges(state) ? setDiscarding(true) : onCancel())}>
            Cancel
          </Button>
          <Button onClick={() => onUse(draft)}>Use this dashboard</Button>
        </Group>
      </Group>
      <DashboardFilterBar
        dashboard={draft}
        values={noValues}
        dispatch={dispatch}
        editing
        settingsFor={settingsFor}
        onSettingsFor={setSettingsFor}
      />
      <DashboardGrid
        items={items}
        onPlace={(id, place) => dispatch(itemPlaced({ id, place }))}
        addMenu={(box) => <AddItems draft={draft} onAdd={(what) => add(what, box)} />}
        fitsContent={(item) => item.kind === 'text'}
      >
        {draw}
      </DashboardGrid>
      {picking && (
        <PickItemDialog
          kind="chart"
          title="Copy a saved chart"
          about="The entry gets its own copy, with its filters. Changing it won’t change the saved chart."
          onPick={async (id) => {
            try {
              const { chart } = await chartClient.getChart({ id });
              if (!chart!.connectionId || !chart!.canQuery) {
                return 'You can’t query this chart’s database, so you can’t copy it.';
              }
              dispatch(chartAdded(fieldsOf(chart!), picking.box));
              return null;
            } catch (error) {
              return errorMessage(error);
            }
          }}
          onClose={() => setPicking(null)}
        />
      )}
      {discarding && (
        <Modal opened onClose={() => setDiscarding(false)} title="Discard changes?">
          <Stack>
            <Text size="sm">The dashboard goes back to how it was before you opened it here.</Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setDiscarding(false)}>
                Keep editing
              </Button>
              <Button color="red" onClick={onCancel}>
                Discard changes
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
    </Stack>
  );
}
