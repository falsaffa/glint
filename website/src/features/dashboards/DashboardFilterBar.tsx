import {
  AccordionChevron,
  ActionIcon,
  Button,
  Checkbox,
  Divider,
  Group,
  Popover,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import type { UnknownAction } from '@reduxjs/toolkit';
import { useCallback, useState } from 'react';

import { ClearHalf } from '../filters/ClearHalf';
import { textOptions } from '../filters/options';
import { describeChoice, filterNames, kindNames, type FilterChoice } from '../filters/value';
import { ListOpenContext, useListOpen, ValuePicker } from '../filters/ValuePicker';
import {
  currentValue,
  dashboardFilterLinked,
  dashboardFilterMoved,
  dashboardFilterRemoved,
  dashboardFilterRenamed,
  dashboardFilterStartsAs,
  dashboardValueChosen,
  type Dashboard,
  type DashboardFilter,
  type FilterLink,
} from './dashboardSlice';

const notLinked = 'Not linked to any chart';

type Dispatch = (action: UnknownAction) => void;

/**
 * The dashboard's filters, above its charts. Viewing, each chooses a value
 * for the charts it's linked to. Editing, each opens its settings.
 */
export function DashboardFilterBar({
  dashboard,
  values,
  dispatch,
  textFrom = 'dashboard',
  editing,
  settingsFor,
  onSettingsFor,
  onValueChange,
}: {
  dashboard: Dashboard;
  /** The values chosen for this viewing. */
  values: Record<string, FilterChoice>;
  dispatch: Dispatch;
  /** Where a text filter's values are read, viewing: through the saved dashboard, or from the SQL of a copy kept elsewhere. */
  textFrom?: 'dashboard' | 'sql';
  editing: boolean;
  /** The filter whose settings are open, in edit mode. */
  settingsFor: string | null;
  onSettingsFor: (id: string | null) => void;
  /** Called when a filter's value changes, to run its charts again. */
  onValueChange?: (filterId: string) => void;
}) {
  if (dashboard.filters.length === 0) {
    return null;
  }
  return (
    <Group gap="xs" role="group" aria-label="Dashboard filters">
      {dashboard.filters.map((filter) =>
        editing ? (
          <SettingsChip
            key={filter.id}
            dashboard={dashboard}
            filter={filter}
            dispatch={dispatch}
            opened={settingsFor === filter.id}
            onOpen={(open) => onSettingsFor(open ? filter.id : null)}
          />
        ) : (
          <ValueChip
            key={filter.id}
            dashboard={dashboard}
            filter={filter}
            chosen={values[filter.id] ?? null}
            dispatch={dispatch}
            textFrom={textFrom}
            onChange={() => onValueChange?.(filter.id)}
          />
        ),
      )}
    </Group>
  );
}

/**
 * Reads a text filter's values from every column it's linked to. A saved
 * dashboard's charts read them through the dashboard, which needs only access
 * to it; charts being edited, from their SQL.
 */
function useOptions(dashboard: Dashboard, links: FilterLink[], saved: boolean) {
  return useCallback(
    () =>
      textOptions(
        links.flatMap((link) => {
          const chart = dashboard.charts.find((c) => c.id === link.chartId);
          const filter = chart?.filters.find((f) => f.id === link.filterId);
          return chart && filter
            ? filter.targets.map((target) =>
                saved
                  ? { dashboardId: dashboard.id, chartId: chart.id, target }
                  : { connectionId: chart.connectionId, sql: chart.sql, target },
              )
            : [];
        }),
      ),
    [dashboard, links, saved],
  );
}

function ValueChip({
  dashboard,
  filter,
  chosen,
  dispatch,
  textFrom,
  onChange,
}: {
  dashboard: Dashboard;
  filter: DashboardFilter;
  /** The value chosen for this viewing. */
  chosen: FilterChoice | null;
  dispatch: Dispatch;
  textFrom: 'dashboard' | 'sql';
  onChange: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const { closeOnEscape, onListOpen } = useListOpen();
  const value = currentValue(filter, chosen ? { [filter.id]: chosen } : {});
  // Outside editing, the dashboard is as saved.
  const loadOptions = useOptions(dashboard, filter.links, textFrom === 'dashboard');
  const unlinked = filter.links.length === 0;
  const text = unlinked ? notLinked : value ? describeChoice(value) : 'Each chart’s own';

  function choose(next: FilterChoice | null) {
    dispatch(dashboardValueChosen({ id: filter.id, value: next }));
    setOpened(false);
    onChange();
  }

  return (
    <Button.Group>
      <Popover
        opened={opened}
        onChange={setOpened}
        position="bottom-start"
        shadow="md"
        trapFocus
        closeOnEscape={closeOnEscape}
      >
        <Popover.Target>
          <Button
            size="xs"
            variant={chosen ? 'light' : 'default'}
            rightSection={<AccordionChevron size={12} />}
            onClick={() => setOpened((o) => !o)}
            aria-label={`${filter.name}: ${text}`}
            disabled={unlinked}
            maw={360}
          >
            <Text span size="xs" fw={600} mr={4}>
              {filter.name}:
            </Text>
            <Text span size="xs" truncate="end" fs={unlinked || !value ? 'italic' : undefined}>
              {text}
            </Text>
          </Button>
        </Popover.Target>
        <Popover.Dropdown>
          <ListOpenContext.Provider value={onListOpen}>
            <ValuePicker
              kind={filter.kind}
              value={value}
              loadOptions={filter.kind === 'text' ? loadOptions : undefined}
              onChange={choose}
            />
          </ListOpenContext.Provider>
        </Popover.Dropdown>
      </Popover>
      {chosen && (
        <ClearHalf
          tooltip="Use the dashboard’s own value"
          label={`Use the dashboard’s own value for ${filter.name}`}
          onClear={() => choose(null)}
        />
      )}
    </Button.Group>
  );
}

function SettingsChip({
  dashboard,
  filter,
  dispatch,
  opened,
  onOpen,
}: {
  dashboard: Dashboard;
  filter: DashboardFilter;
  dispatch: Dispatch;
  opened: boolean;
  onOpen: (open: boolean) => void;
}) {
  const name = filter.name.trim() || 'Untitled filter';
  const linked = filter.links.length;
  const { closeOnEscape, onListOpen } = useListOpen();
  return (
    <Popover
      opened={opened}
      onChange={onOpen}
      position="bottom-start"
      shadow="md"
      trapFocus
      closeOnEscape={closeOnEscape}
    >
      <Popover.Target>
        <Button
          size="xs"
          variant="default"
          rightSection={<AccordionChevron size={12} />}
          onClick={() => onOpen(!opened)}
          aria-label={`Settings for ${name}`}
          maw={360}
        >
          <Text span size="xs" fw={600} mr={4}>
            {name}:
          </Text>
          <Text span size="xs" c={linked ? undefined : 'orange'}>
            {linked ? `${kindNames[filter.kind]} · ${linked} linked` : notLinked}
          </Text>
        </Button>
      </Popover.Target>
      <Popover.Dropdown>
        <ListOpenContext.Provider value={onListOpen}>
          <Settings dashboard={dashboard} filter={filter} dispatch={dispatch} onClose={() => onOpen(false)} />
        </ListOpenContext.Provider>
      </Popover.Dropdown>
    </Popover>
  );
}

function Settings({
  dashboard,
  filter,
  dispatch,
  onClose,
}: {
  dashboard: Dashboard;
  filter: DashboardFilter;
  dispatch: Dispatch;
  onClose: () => void;
}) {
  const index = dashboard.filters.findIndex((f) => f.id === filter.id);
  const name = filter.name.trim() || 'Untitled filter';
  // Every chart filter of this kind, and which dashboard filter has it now.
  const choices = dashboard.charts.flatMap((chart) =>
    chart.filters
      .filter((f) => f.kind === filter.kind)
      .map((f) => {
        const link = { chartId: chart.id, filterId: f.id };
        const owner = dashboard.filters.find((d) =>
          d.links.some((l) => l.chartId === link.chartId && l.filterId === link.filterId),
        );
        return { link, label: `${chart.title} · ${f.name}`, owner };
      }),
  );
  const free = choices.filter((c) => !c.owner).map((c) => c.link);
  const link = (links: FilterLink[], linked: boolean) =>
    dispatch(dashboardFilterLinked({ id: filter.id, links, linked }));

  return (
    <Stack gap="sm" miw={340} maw={460}>
      <Text fw={600} size="sm">
        {filterNames[filter.kind]}
      </Text>
      <TextInput
        size="xs"
        label="Name"
        value={filter.name}
        maxLength={100}
        error={!filter.name.trim() && 'Give the filter a name.'}
        onChange={(e) => dispatch(dashboardFilterRenamed({ id: filter.id, name: e.currentTarget.value }))}
      />

      <Group justify="space-between">
        <Text size="sm" fw={500}>
          Linked to
        </Text>
        <Button size="compact-xs" variant="subtle" disabled={free.length === 0} onClick={() => link(free, true)}>
          Link all
        </Button>
      </Group>
      {choices.length === 0 ? (
        <Text size="xs" c="dimmed">
          No chart on the dashboard has a {filterNames[filter.kind].toLowerCase()}. Add one in a chart’s editor, under
          Filters.
        </Text>
      ) : (
        <Stack gap={6} mah={200} style={{ overflowY: 'auto' }}>
          {choices.map(({ link: l, label, owner }) => (
            <Checkbox
              key={`${l.chartId}/${l.filterId}`}
              size="xs"
              label={label}
              description={owner && owner.id !== filter.id ? `Now linked to “${owner.name}”` : undefined}
              checked={owner?.id === filter.id}
              onChange={(e) => link([l], e.currentTarget.checked)}
            />
          ))}
        </Stack>
      )}

      <StartsAs dashboard={dashboard} filter={filter} dispatch={dispatch} />

      <Divider />
      <Group justify="space-between">
        <Group gap={4}>
          <ActionIcon
            variant="default"
            size="sm"
            aria-label={`Move ${name} left`}
            disabled={index <= 0}
            onClick={() => dispatch(dashboardFilterMoved({ id: filter.id, by: -1 }))}
          >
            ←
          </ActionIcon>
          <ActionIcon
            variant="default"
            size="sm"
            aria-label={`Move ${name} right`}
            disabled={index >= dashboard.filters.length - 1}
            onClick={() => dispatch(dashboardFilterMoved({ id: filter.id, by: 1 }))}
          >
            →
          </ActionIcon>
        </Group>
        <Group gap="xs">
          <Button
            size="xs"
            variant="subtle"
            color="red"
            onClick={() => {
              onClose();
              dispatch(dashboardFilterRemoved(filter.id));
            }}
          >
            Remove
          </Button>
          <Button size="xs" variant="default" onClick={onClose}>
            Close
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}

/** The value the dashboard opens with: each chart's own, or one chosen here. */
function StartsAs({ dashboard, filter, dispatch }: { dashboard: Dashboard; filter: DashboardFilter; dispatch: Dispatch }) {
  const [choosing, setChoosing] = useState(false);
  const loadOptions = useOptions(dashboard, filter.links, false);
  const set = (value: FilterChoice | null) => dispatch(dashboardFilterStartsAs({ id: filter.id, value }));
  return (
    <Stack gap={6}>
      <Text size="sm" fw={500}>
        Starts as
      </Text>
      <SegmentedControl
        size="xs"
        aria-label="Starts as"
        data={[
          { value: 'own', label: 'Each chart’s own' },
          { value: 'value', label: 'A value' },
        ]}
        value={filter.startsAs || choosing ? 'value' : 'own'}
        onChange={(v) => {
          setChoosing(v === 'value');
          if (v === 'own') {
            set(null);
          }
        }}
      />
      {filter.startsAs && !choosing && (
        <Group gap="xs" justify="space-between" wrap="nowrap">
          <Text size="sm" truncate="end">
            {describeChoice(filter.startsAs)}
          </Text>
          <Button size="compact-xs" variant="subtle" onClick={() => setChoosing(true)}>
            Change
          </Button>
        </Group>
      )}
      {choosing && (
        <ValuePicker
          kind={filter.kind}
          value={filter.startsAs}
          loadOptions={filter.kind === 'text' ? loadOptions : undefined}
          onChange={(value) => {
            set(value);
            setChoosing(false);
          }}
        />
      )}
    </Stack>
  );
}
