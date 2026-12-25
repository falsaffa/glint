import { Divider, Group, Skeleton, Stack, Table, VisuallyHidden } from '@mantine/core';
import { useState, type CSSProperties } from 'react';

import { useRole } from '../session/useRole';

/** Says what's loading to screen readers, which skip the outlines. */
export function LoadingStatus({ label }: { label: string }) {
  return (
    <VisuallyHidden role="status" aria-label={label}>
      {label}
    </VisuallyHidden>
  );
}

/** Uneven, as names are, and the same each time, so an outline that takes over from another looks unchanged. */
const names = [150, 110, 180, 125];
const folders = [110, 80, 130, 95];

/** A bar in place of text. On a phone it takes a share of the screen at most, so a table's bars fit. */
const Bar = ({ width, share = 100 }: { width: number; share?: number }) => (
  <Skeleton h={10} w={`min(${width}px, ${share}vw)`} radius="xl" />
);

/** The sidebar while the folders load: two rows, as My Folder and Shared with me, then the organization's. */
export function TreeOutline() {
  const row = (width: number) => (
    // As tall as a folder in the tree.
    <Group key={width} h={40.8} px="sm" gap="sm" wrap="nowrap">
      <Skeleton h={16} w={16} radius="sm" style={{ flexShrink: 0 }} />
      <Bar width={width} />
    </Group>
  );
  return (
    <>
      <LoadingStatus label="Loading folders" />
      <div className="glint-outline" aria-hidden>
        {[75, 100].map(row)}
        <Group h={22} my="xs">
          <Divider label="Organization" labelPosition="left" flex={1} />
        </Group>
        {folders.map(row)}
      </div>
    </>
  );
}

/** The main view while the folders load, so which folder it shows isn't known yet. */
export function FolderOutline() {
  const role = useRole();
  return (
    <Stack className="glint-outline" aria-hidden>
      <div>
        {/* As tall as a folder's name and its buttons, then what the user may do in it. */}
        <Group justify="space-between" mih={28.6}>
          <Skeleton h={18} w={170} radius="xl" />
          {/* Viewers can't create anything, so they have no buttons here. */}
          {role !== 'viewer' && (
            <Group gap="xs">
              <Skeleton h={36} w={91} />
              <Skeleton h={36} w={140} />
              <Skeleton h={36} w={144} />
              <Skeleton h={36} w={112} />
            </Group>
          )}
        </Group>
        <Group h={20.3}>
          <Bar width={300} share={70} />
        </Group>
      </div>
      <Table verticalSpacing="sm" withRowBorders={false}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Name</Table.Th>
            <Table.Th>Kind</Table.Th>
            <Table.Th>Last saved</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          <RowsOutline />
        </Table.Tbody>
      </Table>
    </Stack>
  );
}

interface RowsOutlineProps {
  /** When the wait began, by `performance.now()`, if another outline has been showing since. */
  since?: number;
}

/** Rows of a folder's table, or of Shared with me, while they load. */
export function RowsOutline({ since }: RowsOutlineProps) {
  const [waited] = useState(() => (since === undefined ? 0 : performance.now() - since));
  return names.map((width) => (
    <Table.Tr
      key={width}
      className="glint-outline"
      aria-hidden
      style={{ '--glint-outline-waited': `${Math.round(waited)}ms` } as CSSProperties}
    >
      <Table.Td>
        <Group gap="sm" wrap="nowrap">
          <Skeleton h={16} w={16} radius="sm" style={{ flexShrink: 0 }} />
          <Bar width={width} share={16} />
        </Group>
      </Table.Td>
      <Table.Td>
        <Bar width={120} share={13} />
      </Table.Td>
      <Table.Td>
        <Bar width={230} share={18} />
      </Table.Td>
      <Table.Td w={1}>
        {/* As tall as a row's buttons, which set its height. */}
        <Group h={28} w={60} justify="flex-end">
          <Skeleton h={10} w={18} radius="xl" />
        </Group>
      </Table.Td>
    </Table.Tr>
  ));
}
