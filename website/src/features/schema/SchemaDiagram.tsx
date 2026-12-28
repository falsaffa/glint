import { ActionIcon, Box, Highlight, Paper, Text, Tooltip, useComputedColorScheme, VisuallyHidden } from '@mantine/core';
import { useHotkeys, useReducedMotion } from '@mantine/hooks';
import {
  BaseEdge,
  getSmoothStepPath,
  getViewportForBounds,
  Handle,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import { memo, useCallback, useEffect, useMemo, useRef, type FocusEvent } from 'react';

import { ExpandIcon, KeyIcon, LinkIcon, MinusIcon, PlusIcon, TableIcon, ViewIcon } from '../../components/icons';
import type { SchemaColumn, SchemaForeignKey, SchemaTable } from '../query/schemaSlice';
import { boxHeight, boxWidth, connectingColumns, placeTables } from './places';
import { clickHouseKey, fullName, referencesOf, shortName, type Match } from './schema';

interface Props {
  /** The tables to draw. */
  tables: SchemaTable[];
  /** What the search found among them, or null when nothing is searched for. */
  found: Match[] | null;
  /** What's searched for, marked where it's found in names. */
  wanted: string;
  /** The whole name of the chosen table, whose connections stand out. */
  chosen: string | null;
  onChoose: (table: string | null) => void;
}

/** At this zoom and below, a box's columns are too small to read, so it shows only its name, larger. */
const far = 0.45;

const minZoom = 0.05;

/** The most columns a search adds to a box. */
const mostFound = 3;

/**
 * Tables as boxes, joined by their foreign keys. It's only for looking: where
 * the boxes go is worked out, and they can't be moved. See
 * docs/design-system/diagram.md. It's also in the design playground, so it
 * never calls the API.
 */
export default function SchemaDiagram(props: Props) {
  return (
    <ReactFlowProvider>
      <Diagram {...props} />
    </ReactFlowProvider>
  );
}

function Diagram({ tables, found, wanted, chosen, onChoose }: Props) {
  const flow = useReactFlow<BoxNode | HeadingNode, LineEdge>();
  const still = useReducedMotion();
  const colorScheme = useComputedColorScheme('light');
  const frame = useRef<HTMLDivElement>(null);
  const duration = still ? 0 : 300;

  const columns = useMemo(() => connectingColumns(tables), [tables]);
  const { at, loose, width, height } = useMemo(() => placeTables(tables, columns), [tables, columns]);
  const drawn = useMemo(() => new Map(tables.map((table) => [fullName(table), table])), [tables]);
  const focus = chosen !== null && drawn.has(chosen) ? chosen : null;

  const near = useMemo(() => {
    const names = new Set<string>();
    if (focus) {
      for (const table of tables) {
        const name = fullName(table);
        for (const target of table.foreignKeys.map((key) => fullName(key.target))) {
          if (name === focus || target === focus) {
            names.add(name).add(target);
          }
        }
      }
    }
    return names;
  }, [tables, focus]);

  const matched = useMemo(() => new Map(found?.map(({ table, columns }) => [fullName(table), columns])), [found]);
  const nodes = useMemo(() => {
    const boxes = tables.map((table): BoxNode => {
      const name = fullName(table);
      // What's chosen stands out from the rest, or else what's found does.
      const look = name === focus ? 'chosen' : (focus ? near.has(name) : !found || matched.has(name)) ? 'plain' : 'faded';
      const keys = columns.get(name)!;
      const extra = (matched.get(name) ?? []).filter((column) => !keys.includes(column)).slice(0, mostFound);
      return {
        id: name,
        type: 'table',
        position: at.get(name)!,
        width: boxWidth,
        height: boxHeight(keys.length, table.columns.length),
        // An open box lies over those below it, so nothing has to move.
        zIndex: look === 'chosen' ? 2 : extra.length > 0 ? 1 : 0,
        data: { table, keys, extra, look, wanted },
      };
    });
    return loose
      ? [...boxes, { id: '\u0000loose', type: 'heading' as const, position: { x: loose.x, y: loose.y - 44 }, data: {} }]
      : boxes;
  }, [tables, columns, at, loose, focus, near, found, matched, wanted]);

  const edges = useMemo(
    () =>
      tables.flatMap((table) => {
        const from = fullName(table);
        return table.foreignKeys.flatMap((key, i): LineEdge[] => {
          const to = fullName(key.target);
          if (!drawn.has(to)) {
            return [];
          }
          const [start, end] = [at.get(from)!, at.get(to)!];
          // On the sides that face each other, or both on the right of tables above each other.
          const sides = start.x > end.x ? (['left', 'right'] as const) : start.x < end.x ? (['right', 'left'] as const) : (['right', 'right'] as const);
          const strong = focus !== null && (from === focus || to === focus);
          const faded = focus ? !strong : found !== null && !(matched.has(from) && matched.has(to));
          const color = strong ? 'var(--glint-diagram-chosen)' : 'var(--glint-diagram-line)';
          return [
            {
              id: `${from}\u0000${key.name}\u0000${i}`,
              type: 'line',
              source: from,
              sourceHandle: handleId(key.columns[0]!, sides[0]),
              target: to,
              targetHandle: handleId(key.targetColumns[0]!, sides[1]),
              zIndex: strong ? 1 : 0,
              markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16, markerUnits: 'userSpaceOnUse' },
              style: { stroke: color, strokeWidth: strong ? 2 : 1.25 },
              className: faded ? 'glint-diagram-faded' : undefined,
              data: { label: pairsOf(table, key) },
            },
          ];
        });
      }),
    [tables, drawn, at, focus, found, matched],
  );

  /** Brings everything into view, with room around it, and never larger than it's drawn. */
  const showAll = useCallback(
    (duration: number) => {
      const area = frame.current!.getBoundingClientRect();
      void flow.setViewport(getViewportForBounds({ x: 0, y: 0, width, height }, area.width, area.height, minZoom, 1, '28px'), {
        duration,
      });
    },
    [flow, width, height],
  );

  // Everything in view, to start with and whenever other tables are drawn.
  const placed = useRef<typeof at | null>(null);
  useEffect(() => {
    const first = placed.current !== at;
    placed.current = at;
    const place = focus ? at.get(focus) : undefined;
    if (!place) {
      if (first) {
        showAll(0);
      }
      return;
    }
    const table = drawn.get(focus!)!;
    const height = Math.min(boxHeight(table.columns.length, table.columns.length), 420);
    const { x, y, zoom } = flow.getViewport();
    const area = frame.current!.getBoundingClientRect();
    const [left, top] = [place.x * zoom + x, place.y * zoom + y];
    const inView = left >= 0 && top >= 0 && left + boxWidth * zoom <= area.width && top + height * zoom <= area.height;
    // One clicked on is in view already, so the picture stays where it is.
    if (first || !inView || zoom <= far) {
      void flow.setCenter(place.x + boxWidth / 2, place.y + height / 2, { zoom: Math.max(zoom, 0.85), duration: first ? 0 : duration });
    }
  }, [flow, at, drawn, focus, duration, showAll]);

  // From anywhere on the page, since clicking a box doesn't give it the keyboard.
  useHotkeys([['Escape', () => focus && onChoose(null), { preventDefault: false }]]);

  /** Reached with the keyboard, a box comes into view, as on any page. */
  const show = (event: FocusEvent) => {
    const name = event.target.closest<HTMLElement>('[data-table]')?.dataset.table;
    const place = name && event.target.matches(':focus-visible') ? at.get(name) : undefined;
    if (place) {
      void flow.setCenter(place.x + boxWidth / 2, place.y + 60, { zoom: Math.max(flow.getViewport().zoom, 0.85), duration });
    }
  };

  const zoomed = ({ zoom }: { zoom: number }) => {
    frame.current!.toggleAttribute('data-far', zoom <= far);
  };
  return (
    <Box
      ref={frame}
      className="glint-diagram"
      role="group"
      aria-label="Diagram of the tables"
      onFocus={show}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        className={colorScheme}
        onNodeClick={(_, node) => node.type === 'table' && onChoose(node.id === focus ? null : node.id)}
        onPaneClick={() => onChoose(null)}
        onMove={(_, viewport) => zoomed(viewport)}
        minZoom={minZoom}
        maxZoom={1.75}
        panOnScroll
        zoomOnDoubleClick={false}
        // Only for looking.
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        // The names in the boxes are buttons, so these would be a second stop at each.
        nodesFocusable={false}
        edgesFocusable={false}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        attributionPosition="bottom-left"
      >
        <Panel position="bottom-right">
          <Paper withBorder radius="md" p={4} className="glint-diagram-zoom">
            <ZoomButton label="Zoom out" icon={MinusIcon} onClick={() => void flow.zoomOut({ duration: duration / 2 })} />
            <ZoomButton label="Zoom in" icon={PlusIcon} onClick={() => void flow.zoomIn({ duration: duration / 2 })} />
            <ZoomButton label="Show everything" icon={ExpandIcon} onClick={() => showAll(duration)} />
          </Paper>
        </Panel>
      </ReactFlow>
    </Box>
  );
}

function ZoomButton({ label, icon: Icon, onClick }: { label: string; icon: typeof PlusIcon; onClick: () => void }) {
  return (
    <Tooltip label={label} events={{ hover: true, focus: true, touch: false }}>
      <ActionIcon variant="subtle" color="gray" aria-label={label} onClick={onClick}>
        <Icon size={16} />
      </ActionIcon>
    </Tooltip>
  );
}

const handleId = (column: string, side: 'left' | 'right') => `${side}\u0000${column}`;

/** What a line joins, such as "orders.customer_id → customers.id", with a row for each pair of columns. */
const pairsOf = (table: SchemaTable, key: SchemaForeignKey) =>
  key.columns
    .map((column, i) => `${shortName(table)}.${column} → ${shortName(key.target)}.${key.targetColumns[i]}`)
    .join('\n');

type LineEdge = Edge<{ label: string }, 'line'>;

function Line({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, markerEnd, style, data }: EdgeProps<LineEdge>) {
  const [path] = getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: 10, offset: 24 });
  return (
    <>
      <title>{data?.label}</title>
      <BaseEdge path={path} markerEnd={markerEnd} style={style} interactionWidth={14} />
    </>
  );
}

type BoxNode = Node<
  {
    table: SchemaTable;
    /** The columns that connect it, which always show. */
    keys: string[];
    /** Others that the search found. */
    extra: string[];
    look: 'plain' | 'chosen' | 'faded';
    wanted: string;
  },
  'table'
>;

/** A table: its name, the columns that connect it, and, once it's chosen, all the others. */
const TableBox = memo(function TableBox({ data: { table, keys, extra, look, wanted } }: NodeProps<BoxNode>) {
  const Icon = table.kind === 'view' ? ViewIcon : TableIcon;
  const open = look === 'chosen';
  const others = table.columns.filter(({ name }) => !keys.includes(name) && (open || extra.includes(name)));
  const left = table.columns.length - keys.length - others.length;
  const name = shortName(table);
  const refersTo = [...new Set(table.foreignKeys.map(({ target }) => shortName(target)))];
  const row = (column: SchemaColumn) => (
    <ColumnRow key={column.name} table={table} column={column} wanted={wanted} connecting={keys.includes(column.name)} />
  );
  return (
    <div className="glint-diagram-table glint-lift" data-look={look} data-table={fullName(table)}>
      <button type="button" className="glint-diagram-name" aria-pressed={open} title={table.comment || undefined}>
        <Icon size={15} />
        <Highlight component="span" highlight={wanted} size="sm" fw={600} truncate>
          {name}
        </Highlight>
        {table.kind === 'view' && (
          <Text component="span" size="xs" c="dimmed">
            View
          </Text>
        )}
        {refersTo.length > 0 && <VisuallyHidden>, refers to {refersTo.join(', ')}</VisuallyHidden>}
      </button>
      {/* In place of the rest when it's far away. Its size suits the length of the name. */}
      <span className="glint-diagram-far" aria-hidden style={{ fontSize: Math.max(18, Math.min(46, 380 / name.length)) }}>
        {name}
      </span>
      {table.columns.filter((column) => keys.includes(column.name)).map(row)}
      {/* A long table scrolls inside its box, rather than moving the diagram. */}
      <div className={open ? 'glint-diagram-others nowheel nopan' : undefined}>{others.map(row)}</div>
      {left > 0 && (
        <Text size="xs" c="dimmed" className="glint-diagram-row">
          + {left === 1 ? '1 column' : `${left} columns`}
        </Text>
      )}
    </div>
  );
});

function ColumnRow({
  table,
  column,
  wanted,
  connecting,
}: {
  table: SchemaTable;
  column: SchemaColumn;
  wanted: string;
  connecting: boolean;
}) {
  const refers = referencesOf(table, column.name).length > 0;
  const about = [column.comment, column.primaryKey && (table.engine ? clickHouseKey : 'Primary key')].filter(Boolean);
  return (
    <div className="glint-diagram-row" title={about.join('\n') || undefined}>
      {connecting &&
        (['left', 'right'] as const).flatMap((side) =>
          (['source', 'target'] as const).map((type) => (
            <Handle
              key={side + type}
              id={handleId(column.name, side)}
              type={type}
              position={side === 'left' ? Position.Left : Position.Right}
              isConnectable={false}
            />
          )),
        )}
      <Box component="span" c="dimmed" display="flex" w={14} flex="none">
        {column.primaryKey ? <KeyIcon size={13} /> : refers ? <LinkIcon size={13} /> : null}
      </Box>
      <Highlight component="span" highlight={wanted} size="xs" truncate flex={1}>
        {column.name}
      </Highlight>
      <Text component="span" size="xs" c="dimmed" truncate maw="45%">
        {column.type}
      </Text>
    </div>
  );
}

type HeadingNode = Node<Record<string, never>, 'heading'>;

function Heading() {
  return (
    <Text fw={600} c="dimmed" className="glint-diagram-heading">
      Not connected to other tables
    </Text>
  );
}

const nodeTypes = { table: TableBox, heading: Heading };
const edgeTypes = { line: Line };
