import { Box, Button, Group, Popover, Stack, Text } from '@mantine/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { AnalyzeSettings } from './analyze/analysis';
import { Chart, ChartProblems, type ChartPointer } from './Chart';
import type { ChartPlace } from './compile';
import type { ChartConfig, HighlightConfig, SeriesChartConfig } from './config';
import type { CheckedDraft } from './draft';
import { setHighlightAlong, xValues } from './form/edit';
import { HighlightBoxFields } from './form/ChartForm';
import { highlightAt, readDrag, type MarkedDrag } from './marking';
import { resolveChart, type ChartData } from './resolve';
import { validateConfig } from './validate';

interface Props {
  checked: CheckedDraft;
  /** In pixels, or "fill" to take the height of the parent. */
  height: number | 'fill';
  /** What to draw of an analysis. Keep it the same between renders. */
  analyze?: AnalyzeSettings | null;
  timeZone?: string;
  /** In the editor: highlights can be marked on a bar or line chart, which changes its config. */
  onChange?: (config: ChartConfig) => void;
}

/** Draws a chart that's being edited. While it has a problem, the last one that worked stays, faded. */
export function ChartPreview({ checked: { drawable, problems }, height, analyze, timeZone, onChange }: Props) {
  const [lastDrawn, setLastDrawn] = useState(drawable);
  if (drawable && drawable !== lastDrawn) {
    setLastDrawn(drawable);
  }
  const fill = height === 'fill';
  return (
    <Stack gap="sm" h={fill ? '100%' : undefined}>
      {!drawable && <ChartProblems problems={problems} />}
      {lastDrawn && (
        <Box flex={fill ? 1 : undefined} mih={0} opacity={drawable ? 1 : 0.35} aria-hidden={!drawable}>
          {onChange && lastDrawn.config.type === 'series' ? (
            <MarkableChart
              config={lastDrawn.config}
              data={lastDrawn.data}
              height={height}
              analyze={analyze}
              timeZone={timeZone}
              // Only what's current can change.
              onChange={drawable ? onChange : null}
            />
          ) : (
            <Chart {...lastDrawn} height={height} analyze={analyze} timeZone={timeZone} />
          )}
        </Box>
      )}
    </Stack>
  );
}

const most = 20;

/** Where a drag started, and the highlight it marks so far. */
interface Drag {
  start: ChartPlace;
  marked: MarkedDrag;
}

/** A highlight being made or changed, in the box beside the chart. */
interface Editing {
  /** Its place in the list, or null for a new one. */
  index: number | null;
  highlight: HighlightConfig;
  /** For one marked by dragging, the drag read both ways. */
  readings: MarkedDrag | null;
  /** Where the box points to, from the chart's top left. */
  anchor: [number, number];
}

interface MarkableProps {
  config: SeriesChartConfig;
  data: ChartData;
  height: number | 'fill';
  analyze?: AnalyzeSettings | null;
  timeZone?: string;
  /** Null while the chart has a problem, which keeps it from being marked on. */
  onChange: ((config: ChartConfig) => void) | null;
}

/** A bar or line chart that highlights can be marked on, by dragging, or changed by clicking them. */
function MarkableChart({ config, data, height, analyze, timeZone, onChange }: MarkableProps) {
  const [markingOn, setMarking] = useState(false);
  // While the chart has a problem, it can't be marked on.
  const marking = markingOn && onChange !== null;
  // Kept as state to draw it, and as a ref to read it while the pointer moves.
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragging = useRef<Drag | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const values = useMemo(() => xValues(config, data), [config, data]);
  const full = (config.highlights?.length ?? 0) >= most;
  const blocked = full || !onChange;
  const horizontal = config.orientation === 'horizontal';

  // What's drawn: the chart, with the highlight that's being made or changed.
  const draft = useMemo(() => {
    const highlight = editing?.highlight ?? (drag && drag.marked[drag.marked.along]);
    return highlight ? put(config, editing?.index ?? null, highlight) : null;
  }, [config, editing, drag]);
  const checked = useMemo(() => (draft ? validateConfig(draft) : null), [draft]);
  const shown = checked?.ok ? (checked.value as SeriesChartConfig) : config;

  const follow = useCallback((next: Drag | null) => {
    dragging.current = next;
    setDrag(next);
  }, []);
  const stop = useCallback(() => {
    setMarking(false);
    follow(null);
  }, [follow]);
  useEffect(() => {
    if (!marking || editing) {
      return;
    }
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && stop();
    // Before React has it, so that the Escape that closes the box only closes the box.
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [marking, editing, stop]);

  const anchorOf = ([x, y]: [number, number]): [number, number] => {
    const box = frame.current!.getBoundingClientRect();
    return [x - box.left, y - box.top];
  };
  const pointer = useMemo(
    (): ChartPointer => ({
      marking,
      onDrag: (stage, at, chart) => {
        if (stage === 'start') {
          setEditing(null);
          follow({ start: at, marked: readDrag(chart, values, { start: at, end: at }) });
          return;
        }
        const current = dragging.current;
        if (!current) {
          return;
        }
        const marked = readDrag(chart, values, { start: current.start, end: at });
        if (stage === 'end') {
          follow(null);
          setEditing({ index: null, highlight: marked[marked.along], readings: marked, anchor: anchorOf(at.client) });
        } else if (JSON.stringify(marked) !== JSON.stringify(current.marked)) {
          // Only a change of value draws it again.
          follow({ ...current, marked });
        }
      },
      onClick: (at, chart) => {
        const index = onChange ? highlightAt(chart, at) : null;
        if (index !== null && config.highlights?.[index]) {
          setEditing({ index, highlight: config.highlights[index], readings: null, anchor: anchorOf(at.client) });
        }
      },
    }),
    [marking, values, config, follow, onChange],
  );

  const finish = (next: ChartConfig) => {
    setEditing(null);
    stop();
    onChange?.(next);
  };

  return (
    <Stack gap="sm" h={height === 'fill' ? '100%' : undefined}>
      <Group gap="sm" wrap="nowrap" style={{ flexShrink: 0 }}>
        <Button
          size="compact-sm"
          variant={marking ? 'light' : 'default'}
          aria-pressed={marking}
          // Not the disabled attribute, which would keep the reason from showing.
          data-disabled={(blocked && !marking) || undefined}
          aria-disabled={(blocked && !marking) || undefined}
          onClick={() => (marking ? stop() : !blocked && setMarking(true))}
        >
          Highlight
        </Button>
        <Text size="sm" c="dimmed" truncate>
          {full && !marking && onChange
            ? `A chart can have up to ${most} highlights.`
            : marking
              ? `Drag ${horizontal ? 'up or down' : 'sideways'} to mark a stretch, or ${horizontal ? 'sideways' : 'up or down'} to mark a zone. Escape stops.`
              : null}
        </Text>
      </Group>
      <Box ref={frame} pos="relative" flex={height === 'fill' ? 1 : undefined} mih={0}>
        <Chart
          config={shown}
          data={data}
          height={height}
          analyze={analyze}
          timeZone={timeZone}
          pointer={pointer}
          still={marking || editing !== null}
        />
        <Popover
          opened={editing !== null}
          onDismiss={() => setEditing(null)}
          position="right-start"
          width={320}
          trapFocus
          returnFocus
          // The point it comes from isn't a button, so it isn't marked as one, nor lifted.
          withRoles={false}
        >
          <Popover.Target>
            <div
              style={{
                position: 'absolute',
                left: editing?.anchor[0] ?? 0,
                top: editing?.anchor[1] ?? 0,
                width: 1,
                height: 1,
                pointerEvents: 'none',
              }}
            />
          </Popover.Target>
          <Popover.Dropdown role="dialog" aria-label={editing?.index === null ? 'New highlight' : 'Highlight'}>
            {editing && (
              <HighlightBox
                config={config}
                data={data}
                editing={editing}
                onEdit={setEditing}
                onCancel={() => setEditing(null)}
                onDone={finish}
              />
            )}
          </Popover.Dropdown>
        </Popover>
      </Box>
    </Stack>
  );
}

interface BoxProps {
  config: SeriesChartConfig;
  data: ChartData;
  editing: Editing;
  onEdit: (editing: Editing) => void;
  onCancel: () => void;
  onDone: (config: ChartConfig) => void;
}

/** From, To, Label, and the rest of one highlight, with Add or Done. */
function HighlightBox({ config, data, editing, onEdit, onCancel, onDone }: BoxProps) {
  const { index, highlight, readings } = editing;
  const at = index ?? config.highlights?.length ?? 0;
  const draft = useMemo(() => put(config, index, highlight), [config, index, highlight]);
  const checked = useMemo(() => validateConfig(draft), [draft]);
  const problems = checked.ok ? [] : checked.problems;
  const own = problems.some(({ path }) => path[0] === 'highlights' && path[1] === at);
  const hidden = useMemo(() => {
    if (!checked.ok) {
      return undefined;
    }
    const resolved = resolveChart(checked.value, data);
    return resolved.ok && resolved.value.type === 'series'
      ? resolved.value.highlights.hidden.find((item) => item.index === at)?.reason
      : undefined;
  }, [checked, data, at]);

  const change = useCallback(
    (next: SeriesChartConfig) => onEdit({ ...editing, highlight: next.highlights![at]! }),
    [editing, onEdit, at],
  );
  // After a drag, the other way is the drag read that way. Otherwise, the form's guess.
  const along = useCallback(
    (way: 'x' | 'y') =>
      onEdit({
        ...editing,
        highlight: readings
          ? { ...readings[way], ...keep(highlight) }
          : setHighlightAlong(draft, data, at, way).highlights![at]!,
      }),
    [editing, onEdit, readings, highlight, draft, data, at],
  );

  return (
    <Stack gap="sm">
      <HighlightBoxFields
        config={draft}
        data={data}
        problems={problems}
        index={at}
        hidden={hidden}
        onChange={change}
        onAlong={along}
      />
      <Group justify="space-between" wrap="nowrap">
        {index !== null ? (
          <Button
            variant="subtle"
            color="red"
            size="compact-sm"
            onClick={() => onDone({ ...config, highlights: config.highlights!.filter((_, i) => i !== index) })}
          >
            Remove
          </Button>
        ) : (
          <span />
        )}
        <Group gap="xs" wrap="nowrap">
          <Button variant="default" size="compact-sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="compact-sm" disabled={own} onClick={() => onDone(draft)}>
            {index === null ? 'Add' : 'Done'}
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}

/** A chart with a highlight put at a place in its list, or added at the end. */
function put(config: SeriesChartConfig, index: number | null, highlight: HighlightConfig): SeriesChartConfig {
  const list = [...(config.highlights ?? [])];
  list.splice(index ?? list.length, index === null ? 0 : 1, highlight);
  return { ...config, highlights: list };
}

/** What a highlight keeps when it turns the other way: everything but where it is. */
function keep({ label, showLabel, note, color }: HighlightConfig): Partial<HighlightConfig> {
  return Object.fromEntries(
    Object.entries({ label, showLabel, note, color }).filter(([, value]) => value !== undefined),
  ) as Partial<HighlightConfig>;
}
