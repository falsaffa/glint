import { Anchor, Badge, Box, Group, Paper, Text, Tooltip } from '@mantine/core';
import { use, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Link } from 'react-router';

import { LinkIcon } from '../../components/icons';
import { useAppDispatch, useAppSelector } from '../../store';
import { ChartBody, openConfig } from '../dashboards/DashboardBox';
import { savedTextOptions } from '../filters/options';
import { encodeChoice } from '../filters/value';
import type { ChartFilter } from '../query/querySlice';
import { chartRunDropped, fixedInWords, valuesStillUsed, type FixedValue, type LinkBlock } from './documentSlice';
import { openBelow } from './FigureCaption';
import { PageContext } from './FigureRow';
import { ValueChips } from './ValueChips';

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
 * While editing, its filters are chosen above it. Its caption, if it has
 * one, is inside its border, below it.
 */
export function LinkedChart({
  block,
  onValues,
  caption,
}: {
  block: LinkBlock;
  /** While editing: the values chosen for its filters. Reading, they can't change. */
  onValues?: (values: FixedValue[]) => void;
  /** Its caption, drawn below it, or null when it has none. */
  caption: ReactNode;
}) {
  const dispatch = useAppDispatch();
  const { onNear } = use(PageContext);
  const documentId = useAppSelector((s) => s.document.id);
  const run = useAppSelector((s) => s.document.runs[block.id]);
  const { id, targetId, shown } = block;
  const config = useMemo(() => openConfig(shown.config), [shown.config]);
  const values = valuesStillUsed({ filters: shown.filters, fixedValues: block.fixedValues });
  const words = fixedInWords({ filters: shown.filters, fixedValues: values });
  // A text filter offers the values the saved chart's columns hold.
  const loadOptions = useCallback((filter: ChartFilter) => savedTextOptions(targetId, filter.targets), [targetId]);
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
    <Box
      component="figure"
      ref={box}
      m={0}
      aria-label={shown.name}
      data-link-id={id}
      data-captioned={caption !== null || undefined}
    >
      <Paper
        withBorder
        p="sm"
        h={linkedHeight}
        style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', ...(caption !== null && openBelow) }}
      >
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
          <ValueChips
            label="Values for the linked chart’s filters"
            filters={shown.filters}
            values={values}
            unset="As saved"
            loadOptions={loadOptions}
            onChange={onValues}
          />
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
      {caption}
    </Box>
  );
}
