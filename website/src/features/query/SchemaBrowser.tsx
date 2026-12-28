import {
  AccordionChevron,
  ActionIcon,
  Box,
  Group,
  Highlight,
  ScrollArea,
  Stack,
  Text,
  TextInput,
  Tooltip,
  Tree,
  useTree,
  VisuallyHidden,
  type RenderTreeNodePayload,
  type TreeNodeData,
} from '@mantine/core';
import { useDeferredValue, useEffect, useEffectEvent, useMemo, useState } from 'react';

import { CollapseAllIcon, ColumnIcon, KeyIcon, SearchIcon, TableIcon, ViewIcon } from '../../components/icons';
import { useLanguage } from './languages';
import type { SchemaColumn, SchemaTable } from './schemaSlice';

/** More than this is too slow to draw, and too long to scroll through. */
const maxShown = 200;

/** At most this many tables open to show a column the search found. */
const maxOpened = 10;

/** What each node in the tree stands for, by its value. */
type Item = { table: SchemaTable } | { table: SchemaTable; column: SchemaColumn };

/** The schema's tables, each opening to its columns and their types. */
export function SchemaBrowser({ tables }: { tables: SchemaTable[] }) {
  const language = useLanguage();
  const [filter, setFilter] = useState('');
  const tree = useTree();

  // The box shows each key at once; the tree catches up when there's time, and a
  // new key drops a tree still being made for the last.
  const wanted = useDeferredValue(filter.trim().toLowerCase());
  // Made again only when the tables or the search change: Tree starts over with new data.
  const { matches, data, items, opened } = useMemo(() => {
    const matches = tables.filter(
      (table) =>
        `${table.schema}.${table.name}`.toLowerCase().includes(wanted) ||
        table.columns.some((column) => column.name.toLowerCase().includes(wanted)),
    );
    const items = new Map<string, Item>();
    const data: TreeNodeData[] = matches.slice(0, maxShown).map((table) => {
      items.set(table.id, { table });
      return {
        value: table.id,
        label: table.schema === 'public' || language.namesWithoutSchema ? table.name : `${table.schema}.${table.name}`,
        children: table.columns.map((column) => {
          // Column names are unique within a table, and table IDs are unique.
          const value = `${table.id}\u0000${column.name}`;
          items.set(value, { table, column });
          return { value, label: column.name };
        }),
      };
    });
    // Tables found by a column are opened, so the column shows.
    const opened = wanted
      ? Object.fromEntries(
          matches
            .slice(0, maxShown)
            .filter((table) => table.columns.some((column) => column.name.toLowerCase().includes(wanted)))
            // A short search can find a column in nearly every table, and opening them
            // all draws thousands of rows. The rest stay closed.
            .slice(0, maxOpened)
            .map((table) => [table.id, true]),
        )
      : null;
    return { matches, data, items, opened };
  }, [tables, wanted, language]);

  const openMatches = useEffectEvent(() => {
    if (opened) {
      tree.setExpandedState(opened);
    }
  });
  // After Tree takes the new data, which closes everything.
  useEffect(() => openMatches(), [opened]);

  return (
    <Stack gap="xs" flex={1} mih={0}>
      <Group gap="xs" wrap="nowrap">
        <TextInput
          flex={1}
          aria-label="Find a table or column"
          placeholder="Find a table or column"
          leftSection={<SearchIcon size={16} />}
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
        />
        <Tooltip label="Collapse all">
          <ActionIcon variant="subtle" color="gray" aria-label="Collapse all" onClick={() => tree.collapseAllNodes()}>
            <CollapseAllIcon size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>
      {/* Fills what's left of the pane. Its scrollbar shows only while scrolling, as the chart editor's does. */}
      <ScrollArea flex={1} mih={0} type="scroll">
        {matches.length === 0 && (
          <Text size="sm" c="dimmed">
            {tables.length === 0 ? `This user can’t read any ${language.tables} in this database.` : 'Nothing matches.'}
          </Text>
        )}
        <Tree
          data={data}
          tree={tree}
          levelOffset="md"
          renderNode={({ node, expanded, elementProps }) => {
            const item = items.get(node.value)!;
            return 'column' in item ? (
              <ColumnRow
                table={item.table}
                column={item.column}
                label={String(node.label)}
                highlight={wanted}
                elementProps={elementProps}
              />
            ) : (
              <TableRow
                table={item.table}
                label={String(node.label)}
                highlight={wanted}
                expanded={expanded}
                elementProps={elementProps}
              />
            );
          }}
        />
        {matches.length > maxShown && (
          <Text size="xs" c="dimmed" p="xs">
            Showing {maxShown} of {matches.length}. Type above to narrow them down.
          </Text>
        )}
      </ScrollArea>
    </Stack>
  );
}

/** What a primary key means in ClickHouse, where people would expect it to be unique. */
const clickHouseKey = 'Primary key. ClickHouse sorts by it, and rows can share one.';

/** What shows when pointing at a row, or nothing. */
const lines = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join('\n') || undefined;

type ElementProps = RenderTreeNodePayload['elementProps'];

function TableRow({
  table,
  label,
  highlight,
  expanded,
  elementProps,
}: {
  table: SchemaTable;
  label: string;
  /** The search, marked where it's found in the name. */
  highlight: string;
  expanded: boolean;
  elementProps: ElementProps;
}) {
  const Icon = table.kind === 'view' ? ViewIcon : TableIcon;
  return (
    <Group gap={6} wrap="nowrap" py={4} title={lines(table.comment, table.engine)} {...elementProps}>
      <AccordionChevron
        size={12}
        style={{
          flexShrink: 0,
          transform: expanded ? undefined : 'rotate(-90deg)',
          transition: 'transform 150ms ease',
        }}
      />
      <Box c="dimmed" display="flex" style={{ flexShrink: 0 }}>
        <Icon size={14} />
      </Box>
      <Highlight highlight={highlight} size="sm" truncate flex={1}>
        {label}
      </Highlight>
      {table.kind === 'view' && (
        <Text size="xs" c="dimmed">
          View
        </Text>
      )}
    </Group>
  );
}

function ColumnRow({
  table,
  column,
  label,
  highlight,
  elementProps,
}: {
  table: SchemaTable;
  column: SchemaColumn;
  label: string;
  /** The search, marked where it's found in the name. */
  highlight: string;
  elementProps: ElementProps;
}) {
  return (
    <Box py={2} title={lines(column.comment, column.primaryKey && table.engine && clickHouseKey)} {...elementProps}>
      <Group gap={6} wrap="nowrap">
        <Box c="dimmed" display="flex" style={{ flexShrink: 0 }}>
          {column.primaryKey ? <KeyIcon size={13} /> : <ColumnIcon size={13} />}
        </Box>
        <Highlight highlight={highlight} size="sm" truncate flex={1}>
          {label}
        </Highlight>
        {column.primaryKey && <VisuallyHidden>key</VisuallyHidden>}
        <Text size="xs" c="dimmed" truncate maw="50%">
          {column.type}
        </Text>
      </Group>
      {column.references && (
        <Text size="xs" c="dimmed" truncate pl={19}>
          → {column.references}
        </Text>
      )}
      {column.seen !== undefined && Math.round(column.seen * 100) < 100 && (
        <Text size="xs" c="dimmed" truncate pl={19}>
          In {seenShare(column.seen)} of sampled documents
        </Text>
      )}
    </Box>
  );
}

/** A share of documents, where a field in a few is never said to be in none. */
function seenShare(seen: number): string {
  return seen > 0 && seen < 0.01 ? 'under 1%' : `${Math.round(seen * 100)}%`;
}
