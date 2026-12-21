import { Box, Group, Pagination, Stack, Table, Text, UnstyledButton, useComputedColorScheme } from '@mantine/core';
import { useMemo, useState, type CSSProperties } from 'react';

import { lightestShade, mix, parseColor, readableText, toCss } from './colors';
import { sortRows, type ResolvedTable, type TableCell } from './resolve';
import { chartThemes, type ChartTheme } from './theme';

type Sort = ResolvedTable['sort'];

/**
 * Draws a table chart as a real table, so text can be selected and screen
 * readers read it cell by cell. Every value is a text node.
 */
export function TableChart({ chart }: { chart: ResolvedTable }) {
  const theme = chartThemes[useComputedColorScheme('light')];
  const { config, columns } = chart;

  // Sorting by a heading changes only this view. A new starting sort in the config starts over.
  const [sort, setSort] = useState<Sort>(chart.sort);
  const [startingSort, setStartingSort] = useState<Sort>(chart.sort);
  if (startingSort !== chart.sort && JSON.stringify(startingSort) !== JSON.stringify(chart.sort)) {
    setStartingSort(chart.sort);
    setSort(chart.sort);
  }
  const rows = useMemo(
    () => (sort ? sortRows(chart.rows, sort.column, sort.direction) : chart.rows),
    [chart.rows, sort],
  );

  const perPage = config.rowsPerPage === 'all' ? Infinity : (config.rowsPerPage ?? 50);
  const pages = Math.max(1, Math.ceil(rows.length / perPage));
  const [chosenPage, setPage] = useState(1);
  const page = Math.min(chosenPage, pages);
  const first = (page - 1) * (Number.isFinite(perPage) ? perPage : 0);
  const shown = Number.isFinite(perPage) ? rows.slice(first, first + perPage) : rows;

  const sortBy = (column: number) =>
    setSort((current) =>
      current?.column === column
        ? { column, direction: current.direction === 'ascending' ? 'descending' : 'ascending' }
        : { column, direction: 'ascending' },
    );

  const label = config.title?.text ?? 'Table';
  return (
    <Stack gap="xs" h="100%">
      {config.title && (
        <Box ta={config.title.align ?? 'left'}>
          <Text fw={600} fz={16}>
            {config.title.text}
          </Text>
          {config.title.subtitle && (
            <Text c="dimmed" fz={13}>
              {config.title.subtitle}
            </Text>
          )}
        </Box>
      )}
      <Box flex={1} mih={0} style={{ overflow: 'auto' }}>
        <Table stickyHeader striped={false} highlightOnHover withTableBorder aria-label={label} fz="sm">
          <Table.Thead>
            <Table.Tr>
              {columns.map((column, i) => {
                const direction = sort?.column === i ? sort.direction : null;
                return (
                  <Table.Th
                    key={i}
                    ta={column.align}
                    w={column.width ?? undefined}
                    aria-sort={direction ?? 'none'}
                    style={{ whiteSpace: 'nowrap' }}
                  >
                    <UnstyledButton onClick={() => sortBy(i)} fw={600} fz="sm" aria-label={`Sort by ${column.heading}`}>
                      {column.heading}
                      <Text span c="dimmed" fz="xs" ml={4} aria-hidden>
                        {direction === 'ascending' ? '▲' : direction === 'descending' ? '▼' : ''}
                      </Text>
                    </UnstyledButton>
                  </Table.Th>
                );
              })}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {shown.map((row, r) => (
              <Table.Tr key={first + r}>
                {row.map((cell, i) => (
                  <Table.Td
                    key={i}
                    ta={columns[i]!.align}
                    style={cellStyle(cell, columns[i]!.shade?.color ?? null, theme)}
                  >
                    {cell.text === null ? (
                      <Text span c="dimmed" fz="sm">
                        null
                      </Text>
                    ) : (
                      cell.text
                    )}
                  </Table.Td>
                ))}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Box>
      {pages > 1 && (
        <Group justify="space-between" gap="xs">
          <Text c="dimmed" fz="xs">
            Rows {(first + 1).toLocaleString()}–{(first + shown.length).toLocaleString()} of{' '}
            {rows.length.toLocaleString()}
          </Text>
          <Pagination size="sm" total={pages} value={page} onChange={setPage} aria-label="Pages" />
        </Group>
      )}
    </Stack>
  );
}

/** A cell's colors: from a rule, or else from its column's shade. */
export function cellStyle(cell: TableCell, shadeColor: string | null, theme: ChartTheme): CSSProperties | undefined {
  if (cell.background !== null || cell.color !== null) {
    const parsed = cell.background === null ? null : parseColor(cell.background);
    return {
      background: cell.background ?? undefined,
      color: cell.color ?? (parsed ? readableText(parsed) : undefined),
    };
  }
  if (cell.shade === null) {
    return undefined;
  }
  const color = parseColor(shadeColor ?? theme.palette[0]!);
  const surface = parseColor(theme.surface);
  if (!color || !surface) {
    return undefined;
  }
  const background = mix(surface, color, lightestShade + (1 - lightestShade) * cell.shade);
  return { background: toCss(background), color: readableText(background) };
}
