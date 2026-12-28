import {
  ActionIcon,
  Box,
  Highlight,
  Menu,
  Paper,
  Text,
  Tooltip,
  UnstyledButton,
  useComputedColorScheme,
  VisuallyHidden,
} from '@mantine/core';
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
import { memo, useCallback, useEffect, useMemo, useRef, type CSSProperties, type FocusEvent } from 'react';

import { ExpandIcon, KeyIcon, LinkIcon, MinusIcon, PlusIcon, TableIcon, ViewIcon } from '../../components/icons';
import type { SchemaColumn, SchemaForeignKey, SchemaTable } from '../query/schemaSlice';
import { boxHeight, boxWidth, lineId, placeTables, type Place, type Route } from './places';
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
  /** Goes from one table to another that it refers to, which may not be drawn. */
  onFollow: (from: string, to: string) => void;
}

/** At this zoom and below, a table's columns are too small to read, so its name is larger, and going to it moves closer. */
const far = 0.45;

const minZoom = 0.05;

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

function Diagram({ tables, found, wanted, chosen, onChoose, onFollow }: Props) {
  const flow = useReactFlow<BoxNode | HeadingNode, LineEdge>();
  const still = useReducedMotion();
  const colorScheme = useComputedColorScheme('light');
  const frame = useRef<HTMLDivElement>(null);
  const duration = still ? 0 : 300;

  const { at, routes, loose, width, height } = useMemo(() => placeTables(tables), [tables]);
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

  /** The columns that lines join, by table. */
  const joined = useMemo(() => {
    const ends = new Map<string, Set<string>>();
    const add = (table: string, column: string) => ends.set(table, (ends.get(table) ?? new Set()).add(column));
    for (const table of tables) {
      for (const { columns, target, targetColumns } of table.foreignKeys) {
        add(fullName(table), columns[0]!);
        add(fullName(target), targetColumns[0]!);
      }
    }
    return ends;
  }, [tables]);

  const matched = useMemo(() => new Set(found?.map(({ table }) => fullName(table))), [found]);
  const nodes = useMemo(() => {
    const boxes = tables.map((table): BoxNode => {
      const name = fullName(table);
      // What's chosen stands out from the rest, or else what's found does.
      const look = name === focus ? 'chosen' : (focus ? near.has(name) : !found || matched.has(name)) ? 'plain' : 'faded';
      return {
        id: name,
        type: 'table',
        position: at.get(name)!,
        width: boxWidth,
        height: boxHeight(table.columns.length),
        // Over the lines, so none is ever in front of a name.
        zIndex: 2,
        data: { table, joined: joined.get(name) ?? none, look, wanted },
      };
    });
    return loose
      ? [...boxes, { id: '\u0000loose', type: 'heading' as const, position: { x: loose.x, y: loose.y - 44 }, data: {} }]
      : boxes;
  }, [tables, joined, at, loose, focus, near, found, matched, wanted]);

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
              id: lineId(table, i),
              type: 'line',
              source: from,
              sourceHandle: handleId(key.columns[0]!, sides[0]),
              target: to,
              targetHandle: handleId(key.targetColumns[0]!, sides[1]),
              zIndex: strong ? 1 : 0,
              markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16, markerUnits: 'userSpaceOnUse' },
              style: { stroke: color, strokeWidth: strong ? 2 : 1.25 },
              className: faded ? 'glint-diagram-faded' : undefined,
              data: { label: pairsOf(table, key), route: routes.get(lineId(table, i)) },
            },
          ];
        });
      }),
    [tables, drawn, at, routes, focus, found, matched],
  );

  /** Brings everything into view, with room around it, and never larger than it's drawn. */
  const showAll = useCallback(
    (duration: number) => {
      const area = frame.current!.getBoundingClientRect();
      void flow.setViewport(getViewportForBounds({ x: 0, y: 0, width, height }, area.width, area.height, minZoom, 1, '40px'), {
        duration,
      });
    },
    [flow, width, height],
  );

  /** Brings a table to the middle, close enough to read. */
  const goTo = useCallback(
    (name: string, duration: number) => {
      const place = at.get(name)!;
      const height = Math.min(boxHeight(drawn.get(name)!.columns.length), 420);
      void flow.setCenter(place.x + boxWidth / 2, place.y + height / 2, { zoom: Math.max(flow.getViewport().zoom, 0.85), duration });
    },
    [flow, at, drawn],
  );

  /** The table that a foreign key is leading to, until it's there. */
  const leading = useRef<string | null>(null);
  const follow = (from: string, to: string) => {
    if (to === focus) {
      goTo(to, duration);
    } else {
      leading.current = to;
      onFollow(from, to);
    }
  };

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
    const height = Math.min(boxHeight(table.columns.length), 420);
    const { x, y, zoom } = flow.getViewport();
    const area = frame.current!.getBoundingClientRect();
    const [left, top] = [place.x * zoom + x, place.y * zoom + y];
    const inView = left >= 0 && top >= 0 && left + boxWidth * zoom <= area.width && top + height * zoom <= area.height;
    const led = leading.current === focus;
    leading.current = null;
    // One clicked on is in view already, so the picture stays where it is.
    if (first || led || !inView || zoom <= far) {
      goTo(focus!, first ? 0 : duration);
    }
  }, [flow, at, drawn, focus, duration, showAll, goTo]);

  // From anywhere on the page, since clicking a box doesn't give it the keyboard.
  useHotkeys([['Escape', () => focus && onChoose(null), { preventDefault: false }]]);

  /** Reached with the keyboard, a box comes into view, as on any page. */
  const show = (event: FocusEvent) => {
    const name = event.target.closest<HTMLElement>('[data-table]')?.dataset.table;
    const place = name && event.target.matches(':focus-visible') ? at.get(name) : undefined;
    if (place) {
      const row = event.target instanceof HTMLElement ? event.target.offsetTop : 0;
      void flow.setCenter(place.x + boxWidth / 2, place.y + row + 60, { zoom: Math.max(flow.getViewport().zoom, 0.85), duration });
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
        onNodeClick={(event, node) => {
          const clicked = event.target as Element;
          const to = clicked.closest<HTMLElement>('[data-to]')?.dataset.to;
          if (to) {
            follow(node.id, to);
          } else if (node.type === 'table' && !clicked.closest('[aria-haspopup]')) {
            onChoose(node.id === focus ? null : node.id);
          }
        }}
        onEdgeClick={(_, edge) => follow(edge.source, edge.target)}
        onPaneClick={() => onChoose(null)}
        onMove={(_, viewport) => zoomed(viewport)}
        minZoom={minZoom}
        maxZoom={1.75}
        panOnScroll
        zoomOnDoubleClick={false}
        // Lines can be clicked, and React Flow would otherwise not move the picture from one.
        noPanClassName=""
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

type LineEdge = Edge<{ label: string; route: Route | undefined }, 'line'>;

function Line({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, markerEnd, style, data }: EdgeProps<LineEdge>) {
  const route = data?.route;
  const path = route
    ? pathAlong(route, { x: sourceX, y: sourceY }, { x: targetX, y: targetY })
    : getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: 10, offset: 24 })[0];
  return (
    <>
      <title>{data?.label}</title>
      <BaseEdge path={path} markerEnd={markerEnd} style={style} interactionWidth={14} />
    </>
  );
}

/** Along a route's lanes and levels, with round corners. */
function pathAlong({ lanes, levels }: Route, start: Place, end: Place): string {
  const heights = [start.y, ...levels, end.y];
  const corners = lanes.flatMap((x, i) => [
    { x, y: heights[i]! },
    { x, y: heights[i + 1]! },
  ]);
  const points = [start, ...corners, end];
  const steps = corners.map((corner, i) => {
    const [before, after] = [points[i]!, points[i + 2]!];
    const length = (to: Place) => Math.abs(to.x - corner.x) + Math.abs(to.y - corner.y);
    const radius = Math.min(10, length(before) / 2, length(after) / 2);
    const towards = (to: Place) =>
      `${corner.x + Math.sign(to.x - corner.x) * radius},${corner.y + Math.sign(to.y - corner.y) * radius}`;
    return `L ${towards(before)} Q ${corner.x},${corner.y} ${towards(after)}`;
  });
  return `M ${start.x},${start.y} ${steps.join(' ')} L ${end.x},${end.y}`;
}

type BoxNode = Node<
  {
    table: SchemaTable;
    /** Its columns that lines join. */
    joined: Set<string>;
    look: 'plain' | 'chosen' | 'faded';
    wanted: string;
  },
  'table'
>;

const none = new Set<string>();

/** A table: its name, and all its columns, in the database's order. */
const TableBox = memo(function TableBox({ data: { table, joined, look, wanted } }: NodeProps<BoxNode>) {
  const Icon = table.kind === 'view' ? ViewIcon : TableIcon;
  const name = shortName(table);
  const refersTo = [...new Set(table.foreignKeys.map(({ target }) => shortName(target)))];
  return (
    <div className="glint-diagram-table glint-lift" data-look={look} data-table={fullName(table)}>
      {/* From far away, the name takes the size that suits its length. */}
      <button
        type="button"
        className="glint-diagram-name"
        aria-pressed={look === 'chosen'}
        title={table.comment || undefined}
        style={{ '--glint-diagram-far-size': `${Math.max(14, Math.min(34, 440 / name.length))}px` } as CSSProperties}
      >
        <Icon size={16} />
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
      {table.columns.map((column) => (
        <ColumnRow key={column.name} table={table} column={column} wanted={wanted} joined={joined.has(column.name)} />
      ))}
    </div>
  );
});

function ColumnRow({
  table,
  column,
  wanted,
  joined,
}: {
  table: SchemaTable;
  column: SchemaColumn;
  wanted: string;
  joined: boolean;
}) {
  const refersTo = [...new Map(referencesOf(table, column.name).map((reference) => [fullName(reference.table), reference.table]))];
  const refers = refersTo.length > 0;
  // The type too, since a long one is cut short.
  const about = [`${column.name}: ${column.type}`, column.comment, column.primaryKey && (table.engine ? clickHouseKey : 'Primary key')].filter(Boolean);
  const inside = (
    <>
      {joined &&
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
      <Highlight component="span" highlight={wanted} size="xs" truncate flex="1 1 auto">
        {column.name}
      </Highlight>
      <Text component="span" size="xs" c="dimmed" truncate flex="0 1000 auto" miw={48} ta="right">
        {column.type}
      </Text>
    </>
  );
  if (!refers) {
    return (
      <div className="glint-diagram-row" title={about.join('\n')}>
        {inside}
      </div>
    );
  }
  const names = refersTo.map(([, target]) => shortName(target));
  // The diagram follows what's clicked with a data-to.
  const button = (to?: string) => (
    <UnstyledButton
      className="glint-diagram-row"
      data-to={to}
      aria-label={`${column.name}, ${column.type}, go to ${names.join(' or ')}`}
      title={[...about, `Go to ${names.join(' or ')}`].join('\n')}
    >
      {inside}
    </UnstyledButton>
  );
  if (refersTo.length === 1) {
    return button(refersTo[0]![0]);
  }
  // Seldom, a column is in foreign keys to several tables, so it asks which.
  return (
    <Menu position="bottom-start">
      <Menu.Target>{button()}</Menu.Target>
      <Menu.Dropdown>
        {refersTo.map(([to, target]) => (
          <Menu.Item key={to} data-to={to}>
            {shortName(target)}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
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
