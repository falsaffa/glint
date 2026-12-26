import { Button, Menu, Text } from '@mantine/core';

import { filterNames, type Kind } from '../filters/value';
import { maxCharts, maxTexts, type Dashboard } from './dashboardSlice';

export type Addition = 'new-chart' | 'copy-chart' | 'text';

/** Why nothing more of a kind can be added, if it can't. */
export const chartsFull = ({ charts }: Dashboard) =>
  charts.length >= maxCharts ? `A dashboard holds at most ${maxCharts} charts.` : null;
export const textsFull = ({ texts }: Dashboard) =>
  texts.length >= maxTexts ? `A dashboard holds at most ${maxTexts} text sections.` : null;

/** What can be added to a dashboard, as items of a menu. One that's full says so. */
export function AddItems({ draft, onAdd }: { draft: Dashboard; onAdd: (what: Addition) => void }) {
  const items: { what: Addition; label: string; full: string | null }[] = [
    { what: 'new-chart', label: 'New chart', full: chartsFull(draft) },
    { what: 'copy-chart', label: 'Copy a saved chart…', full: chartsFull(draft) },
    { what: 'text', label: 'Text', full: textsFull(draft) },
  ];
  return items.map(({ what, label, full }) => (
    <Menu.Item key={what} disabled={full !== null} onClick={() => onAdd(what)}>
      {label}
      {full && <Text size="xs">{full}</Text>}
    </Menu.Item>
  ));
}

interface AddMenuProps {
  draft: Dashboard;
  onAdd: (what: Addition) => void;
  /** Whether the focus comes back to the button once something is chosen. */
  returnFocus: boolean;
}

/** Adds a chart or text at the bottom of a dashboard. */
export function AddMenu({ draft, onAdd, returnFocus }: AddMenuProps) {
  return (
    <Menu position="bottom-end" returnFocus={returnFocus}>
      <Menu.Target>
        <Button variant="light" rightSection={<span aria-hidden>▾</span>}>
          Add
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <AddItems draft={draft} onAdd={onAdd} />
      </Menu.Dropdown>
    </Menu>
  );
}

/** Adds a filter to a dashboard. */
export function AddFilterMenu({ onAdd }: { onAdd: (kind: Kind) => void }) {
  return (
    <Menu position="bottom-end">
      <Menu.Target>
        <Button variant="light" rightSection={<span aria-hidden>▾</span>}>
          Add filter
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {(['date', 'text', 'number', 'boolean', 'grain'] as const).map((kind) => (
          <Menu.Item key={kind} onClick={() => onAdd(kind)}>
            {filterNames[kind]}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
