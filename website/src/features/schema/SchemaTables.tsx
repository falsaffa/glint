import { Accordion, Anchor, Box, Button, Group, Highlight, Stack, Table, Text, Tooltip } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { Link, type To } from 'react-router';

import { KeyIcon, TableIcon, ViewIcon } from '../../components/icons';
import { useLanguage } from '../query/languages';
import type { SchemaColumn, SchemaTable, TableName } from '../query/schemaSlice';
import { clickHouseKey, fullName, openedBy, referencesOf, seenShare, shortName, type Match, type Reference } from './schema';

/** How many tables show at first, and how many more each time. */
const step = 200;

interface Props {
  matches: Match[];
  /** What's searched for, marked where it's found in names. */
  wanted: string;
  /** The columns that refer to each table, by its whole name. */
  referredBy: Map<string, Reference[]>;
  /** The whole name of the table the address has, which is open and in view. */
  chosen: string | null;
  onChoose: (table: string | null) => void;
  /** The address of this page with a table chosen. */
  linkTo: (table: TableName) => To;
  /** The address of the diagram with a table chosen. */
  diagramOf: (table: TableName) => To;
  /** Someone is going to a table through a reference, so it has to be in the list. */
  onFollow: (table: TableName) => void;
}

/** The schema's tables, as wide as the page, each opening to its columns and what refers to it. */
export function SchemaTables({ matches, wanted, referredBy, chosen, onChoose, linkTo, diagramOf, onFollow }: Props) {
  const language = useLanguage();
  const chosenAt = chosen === null ? -1 : matches.findIndex(({ table }) => fullName(table) === chosen);
  const chosenId = matches[chosenAt]?.table.id;
  const [limit, setLimit] = useState(step);
  const [open, setOpen] = useState<string[]>([]);

  // A new search opens what it found by a column, and choosing a table opens that one.
  const [shownFor, setShownFor] = useState<{ wanted: string; chosenId: string | undefined }>({ wanted: '', chosenId: undefined });
  if (shownFor.wanted !== wanted || shownFor.chosenId !== chosenId) {
    setShownFor({ wanted, chosenId });
    const kept = shownFor.wanted === wanted ? open : openedBy(matches);
    setOpen(chosenId && !kept.includes(chosenId) ? [...kept, chosenId] : kept);
  }

  // Whoever opened the page on a table hasn't been anywhere on it yet, so the keyboard stays at its start.
  const arrivedAt = useRef(chosenId);
  const controls = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    const control = chosenId && controls.current.get(chosenId);
    if (control) {
      // Opened by hand, it's in view already, and stays where it is.
      const { top, bottom } = control.getBoundingClientRect();
      const area = control.closest('.mantine-ScrollArea-viewport')?.getBoundingClientRect();
      if (area && (top < area.top || bottom > area.bottom)) {
        control.scrollIntoView({ block: 'start' });
      }
      // After a reference, which may be gone from the page, the keyboard goes on from its table.
      if (chosenId !== arrivedAt.current) {
        control.focus({ preventScroll: true });
      }
    }
    if (chosenId !== arrivedAt.current) {
      arrivedAt.current = undefined;
    }
  }, [chosenId]);

  const change = (next: string[]) => {
    const opened = next.find((id) => !open.includes(id));
    setOpen(next);
    if (opened) {
      onChoose(fullName(matches.find(({ table }) => table.id === opened)!.table));
    } else if (chosenId && !next.includes(chosenId)) {
      onChoose(null);
    }
  };

  const shown = Math.max(limit, chosenAt + 1);
  const reference = (to: Reference, key: number) => (
    <Anchor key={key} component={Link} to={linkTo(to.table)} size="sm" onClick={() => onFollow(to.table)}>
      {shortName(to.table, language)}.{to.column}
    </Anchor>
  );
  return (
    <Stack gap="sm">
      <Accordion multiple chevronPosition="left" keepMounted={false} value={open} onChange={change} variant="contained">
        {matches.slice(0, shown).map(({ table }) => (
          <Accordion.Item key={table.id} value={table.id}>
            <Accordion.Control
              // The ring would be cut off at the sides of what scrolls.
              style={{ outlineOffset: -2 }}
              ref={(control: HTMLButtonElement | null) => {
                if (control) {
                  controls.current.set(table.id, control);
                } else {
                  controls.current.delete(table.id);
                }
              }}
            >
              <TableHeading table={table} wanted={wanted} />
            </Accordion.Control>
            <Accordion.Panel>
              <Stack gap="sm">
                <Columns table={table} wanted={wanted} reference={reference} />
                <Group justify="space-between" align="flex-end">
                  <ReferredBy references={referredBy.get(fullName(table))} reference={reference} />
                  <Button size="compact-sm" variant="subtle" ml="auto" component={Link} to={diagramOf(table)}>
                    Show in diagram
                  </Button>
                </Group>
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        ))}
      </Accordion>
      {matches.length > shown && (
        <Group gap="sm">
          <Text size="sm" c="dimmed">
            Showing {shown} of {matches.length}
          </Text>
          <Button size="compact-sm" variant="default" onClick={() => setLimit(shown + step)}>
            Show {Math.min(step, matches.length - shown)} more
          </Button>
        </Group>
      )}
    </Stack>
  );
}

function TableHeading({ table, wanted }: { table: SchemaTable; wanted: string }) {
  const language = useLanguage();
  const Icon = table.kind === 'view' ? ViewIcon : TableIcon;
  const about = [
    table.kind === 'view' && 'View',
    table.engine,
    table.columns.length === 1 ? '1 column' : `${table.columns.length} columns`,
  ];
  return (
    <Group gap="xs" wrap="nowrap">
      <Box c="dimmed" display="flex" flex="none">
        <Icon size={16} />
      </Box>
      <Highlight highlight={wanted} size="sm" fw={500} truncate maw="50%" flex="none">
        {shortName(table, language)}
      </Highlight>
      <Text size="xs" c="dimmed" flex="none">
        {about.filter(Boolean).join(' · ')}
      </Text>
      <Text size="xs" c="dimmed" truncate flex={1} title={table.comment || undefined}>
        {table.comment}
      </Text>
    </Group>
  );
}

type ShowReference = (to: Reference, key: number) => React.ReactNode;

/** A table's columns. A heading with nothing under it is left out. */
function Columns({ table, wanted, reference }: { table: SchemaTable; wanted: string; reference: ShowReference }) {
  const language = useLanguage();
  // Databases say that any column of a view can be empty, whether or not it can.
  const nullable = table.kind !== 'view';
  // Fields of documents come from a sample, so how many have each says more.
  const sampled = table.columns.some(({ seen }) => seen !== undefined);
  const refers = table.foreignKeys.length > 0;
  const comments = table.columns.some(({ comment }) => comment);
  return (
    <Table.ScrollContainer minWidth={480}>
      <Table aria-label={`Columns of ${shortName(table, language)}`}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Column</Table.Th>
            <Table.Th>Type</Table.Th>
            {nullable && <Table.Th>Can be empty</Table.Th>}
            {sampled && <Table.Th>In sampled documents</Table.Th>}
            {refers && <Table.Th>Refers to</Table.Th>}
            {comments && <Table.Th w="40%">Comment</Table.Th>}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {table.columns.map((column) => (
            <Table.Tr key={column.name}>
              <Table.Td>
                <Group gap={6} wrap="nowrap">
                  <Highlight highlight={wanted} size="sm" style={{ wordBreak: 'break-word' }}>
                    {column.name}
                  </Highlight>
                  {column.primaryKey && <PrimaryKey table={table} />}
                </Group>
              </Table.Td>
              <Table.Td>
                <Text size="sm" c="dimmed" style={{ wordBreak: 'break-word' }}>
                  {column.type}
                </Text>
              </Table.Td>
              {nullable && <Table.Td>{canBeEmpty(column)}</Table.Td>}
              {sampled && (
                <Table.Td>
                  <Text size="sm">{column.seen !== undefined && seenShare(column.seen)}</Text>
                </Table.Td>
              )}
              {refers && (
                <Table.Td>
                  <Stack gap={2} align="flex-start">
                    {referencesOf(table, column.name).map(reference)}
                  </Stack>
                </Table.Td>
              )}
              {comments && (
                <Table.Td>
                  <Text size="sm" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                    {column.comment}
                  </Text>
                </Table.Td>
              )}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

const canBeEmpty = ({ nullable }: SchemaColumn) => (
  <Text size="sm" c={nullable ? undefined : 'dimmed'}>
    {nullable ? 'Yes' : 'No'}
  </Text>
);

function PrimaryKey({ table }: { table: SchemaTable }) {
  const label = table.engine ? clickHouseKey : 'Primary key';
  return (
    <Tooltip label={label}>
      <Box c="dimmed" display="flex" flex="none" role="img" aria-label={label}>
        <KeyIcon size={14} />
      </Box>
    </Tooltip>
  );
}

function ReferredBy({ references, reference }: { references: Reference[] | undefined; reference: ShowReference }) {
  return (
    references && (
      <Group gap="xs" px="xs" flex={1}>
        <Text size="sm" c="dimmed">
          Referred to by
        </Text>
        {references.map(reference)}
      </Group>
    )
  );
}
