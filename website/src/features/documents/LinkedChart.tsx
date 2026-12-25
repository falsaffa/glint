import { AccordionChevron, Anchor, Badge, Box, Button, Group, Paper, Popover, Text, Tooltip } from '@mantine/core';
import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';

import { LinkIcon } from '../../components/icons';
import { useAppDispatch, useAppSelector } from '../../store';
import { ChartBody, openConfig } from '../dashboards/DashboardBox';
import { ClearHalf } from '../filters/ClearHalf';
import { savedTextOptions } from '../filters/options';
import { describeChoice, encodeChoice, type FilterChoice } from '../filters/value';
import { ListOpenContext, useListOpen, ValuePicker } from '../filters/ValuePicker';
import type { ChartFilter } from '../query/querySlice';
import { chartRunDropped, fixedInWords, valuesStillUsed, type FixedValue, type LinkBlock } from './documentSlice';
import { PageContext } from './FigureRow';

/** How tall a linked chart's box is: a row's own height, to start. */
export const linkedHeight = 360;

/** How far from the screen a chart starts to run, as a document chart does. */
const nearMargin = '600px 0px';

/** Where the chart opens, with the values it's shown with here. */
function chartAddress(chartId: string, values: FixedValue[]) {
  const search = new URLSearchParams(values.map((v) => [`f.${v.filterId}`, encodeChoice(v.value)]));
  return `/charts/${chartId}${values.length ? `?${search}` : ''}`;
}

/**
 * A saved chart linked into a document, shown whole: run as it's saved now,
 * with the reader's own access and the values chosen for it here. It's marked
 * as linked, so that readers can tell it from the document's own charts: it
 * changes when the chart does, and it's gone if the chart is deleted.
 * While editing, its filters are chosen above it.
 */
export function LinkedChart({
  block,
  onValues,
}: {
  block: LinkBlock;
  /** While editing: the values chosen for its filters. Reading, they can't change. */
  onValues?: (values: FixedValue[]) => void;
}) {
  const dispatch = useAppDispatch();
  const { onNear } = use(PageContext);
  const documentId = useAppSelector((s) => s.document.id);
  const run = useAppSelector((s) => s.document.runs[block.id]);
  const { id, targetId, shown } = block;
  const config = useMemo(() => openConfig(shown.config), [shown.config]);
  const values = valuesStillUsed({ filters: shown.filters, fixedValues: block.fixedValues });
  const words = fixedInWords({ filters: shown.filters, fixedValues: values });
  const box = useRef<HTMLElement>(null);
  const { connectionId } = shown;

  useEffect(() => {
    const element = box.current;
    if (!element || !connectionId) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          onNear(id);
        }
      },
      { rootMargin: nearMargin },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [id, connectionId, onNear]);

  // New values make the run out of date: it runs again with them.
  const valuesKey = JSON.stringify(values);
  const ranWith = useRef(valuesKey);
  useEffect(() => {
    if (ranWith.current === valuesKey || !documentId) {
      return;
    }
    ranWith.current = valuesKey;
    dispatch(chartRunDropped({ documentId, chartId: id }));
    onNear(id);
  }, [valuesKey, documentId, id, dispatch, onNear]);

  const where = shown.folderName ? `from ${shown.folderName}` : 'from elsewhere in Glint';
  return (
    <Box component="figure" ref={box} m={0} aria-label={shown.name} data-link-id={id}>
      <Paper withBorder p="sm" h={linkedHeight} style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <Group gap="xs" wrap="nowrap" justify="space-between">
          {onValues ? (
            <Text fw={600} size="sm" truncate="end" title={shown.name}>
              {shown.name}
            </Text>
          ) : (
            <Anchor
              component={Link}
              to={chartAddress(targetId, values)}
              fw={600}
              size="sm"
              c="inherit"
              truncate="end"
              title={`Open ${shown.name}`}
            >
              {shown.name}
            </Anchor>
          )}
          <Tooltip
            label={`Linked ${where}. This is the saved chart as it is now: it changes when the chart does, and it’s gone from here if the chart is deleted.`}
            multiline
            maw={320}
            withinPortal
          >
            <Badge
              variant="light"
              color="gray"
              radius="sm"
              leftSection={<LinkIcon size={12} />}
              tabIndex={0}
              style={{ flexShrink: 0, textTransform: 'none' }}
            >
              Linked
            </Badge>
          </Tooltip>
        </Group>
        {shown.description && (
          <Text size="xs" c="dimmed" lineClamp={2}>
            {shown.description}
          </Text>
        )}
        {onValues ? (
          <ValueChips chartId={targetId} filters={shown.filters} values={values} onChange={onValues} />
        ) : (
          words && (
            <Text size="xs" c="dimmed" truncate="end" title={words}>
              {words}
            </Text>
          )
        )}
        <Box pos="relative" flex={1} mt="xs" mih={0}>
          <Box pos="absolute" inset={0}>
            {run || !connectionId || !config.ok ? (
              <ChartBody
                title={shown.name}
                config={config}
                run={run}
                connectionId={connectionId}
                noDatabase="This chart’s database connection was deleted. Open the chart to choose another."
              />
            ) : null}
          </Box>
        </Box>
      </Paper>
    </Box>
  );
}

/** The linked chart's filters, while editing: the values chosen are kept with the link. */
function ValueChips({
  chartId,
  filters,
  values,
  onChange,
}: {
  chartId: string;
  filters: ChartFilter[];
  values: FixedValue[];
  onChange: (values: FixedValue[]) => void;
}) {
  if (filters.length === 0) {
    return null;
  }
  const choose = (filterId: string, value: FilterChoice | null) =>
    onChange([...values.filter((v) => v.filterId !== filterId), ...(value ? [{ filterId, value }] : [])]);
  return (
    <Group gap="xs" mt={4} role="group" aria-label="Values for the linked chart’s filters">
      {filters.map((filter) => (
        <ValueChip
          key={filter.id}
          chartId={chartId}
          filter={filter}
          value={values.find((v) => v.filterId === filter.id)?.value ?? null}
          onChange={(value) => choose(filter.id, value)}
        />
      ))}
    </Group>
  );
}

function ValueChip({
  chartId,
  filter,
  value,
  onChange,
}: {
  chartId: string;
  filter: ChartFilter;
  value: FilterChoice | null;
  onChange: (value: FilterChoice | null) => void;
}) {
  const [opened, setOpened] = useState(false);
  const { closeOnEscape, onListOpen } = useListOpen();
  const loadOptions = useCallback(() => savedTextOptions(chartId, filter.targets), [chartId, filter.targets]);
  const name = filter.name.trim() || 'Untitled filter';
  const text = value ? describeChoice(value) : 'As saved';
  const own = filter.kind === 'date' ? 'period' : 'value';

  const choose = (next: FilterChoice | null) => {
    setOpened(false);
    onChange(next);
  };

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
            variant={value ? 'light' : 'default'}
            rightSection={<AccordionChevron size={12} />}
            onClick={() => setOpened((o) => !o)}
            aria-label={`${name}: ${text}`}
            maw={360}
          >
            <Text span size="xs" fw={600} mr={4}>
              {name}:
            </Text>
            <Text span size="xs" truncate="end" fs={value ? undefined : 'italic'}>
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
      {value && (
        <ClearHalf
          tooltip={`Use the chart’s own ${own}`}
          label={`Use the chart’s own ${own} for ${name}`}
          onClear={() => choose(null)}
        />
      )}
    </Button.Group>
  );
}
