import { Box, Group, Pagination, Stack, Table, Text, UnstyledButton } from '@mantine/core';
import { useMemo, useState, type CSSProperties } from 'react';

import { useChartTheme } from './ChartColorsProvider';
import { lightestShade, mix, parseColor, readableText, toCss, toHex, withContrast, type Rgb } from './colors';
import type { TableChartConfig } from './config';
import { sortRows, type ShadeKey, type MatrixCell, type ResolvedMatrix, type ResolvedTable, type TableCell, type TableColumn } from './resolve';
import { configColor, type ChartTheme } from './theme';

type Sort = ResolvedTable['sort'];

/**
 * Draws a table chart as a real table, so text can be selected and screen
 * readers read it cell by cell. Every value is a text node.
 */
export function TableChart({ chart }: { chart: ResolvedTable }) {
  const theme = useChartTheme();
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
      <ChartTitle title={config.title} />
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
          {chart.totals && <TotalsRow values={chart.totals} alignments={columns.map((column) => column.align)} />}
        </Table>
      </Box>
      <ShadeKeys keys={chart.shadeKeys} />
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

/** The row from ClickHouse's WITH TOTALS, under all the others on every page. */
export function TotalsRow({ values, alignments }: { values: (string | null)[]; alignments?: TableColumn['align'][] }) {
  return (
    <Table.Tfoot>
      <Table.Tr style={{ borderTop: '2px solid var(--table-border-color)', borderBottom: 'none' }}>
        <Table.Th colSpan={values.length} scope="rowgroup" pb={0}>
          <Text c="dimmed" fz="xs" fw={600}>
            Totals
          </Text>
        </Table.Th>
      </Table.Tr>
      <Table.Tr>
        {values.map((value, i) => (
          <Table.Td key={i} ta={alignments?.[i]} fw={600}>
            {value === null ? (
              <Text span c="dimmed" fz="sm">
                null
              </Text>
            ) : (
              value
            )}
          </Table.Td>
        ))}
      </Table.Tr>
    </Table.Tfoot>
  );
}

/** A cell's colors: from a rule, or else from its column's shade. */
export function cellStyle(cell: TableCell, shadeColor: string | null, theme: ChartTheme): CSSProperties | undefined {
  if (cell.background !== null || cell.color !== null) {
    const background = cell.background === null ? undefined : configColor(cell.background, theme);
    const parsed = background === undefined ? null : parseColor(background);
    return {
      background,
      color: cell.color === null ? (parsed ? readableText(parsed) : undefined) : textColor(cell.color, parsed, theme),
    };
  }
  if (cell.shade === null) {
    return undefined;
  }
  const named = cell.shadeColor ?? shadeColor;
  const color = parseColor(named === null ? theme.palette[0]! : configColor(named, theme));
  const surface = parseColor(theme.surface);
  if (!color || !surface) {
    return undefined;
  }
  const background = mix(surface, color, lightestShade + (1 - lightestShade) * cell.shade);
  return { background: toCss(background), color: readableText(background) };
}

/** The positive and negative colors are made readable as text. Any other color is used as the config says. */
function textColor(color: string, background: Rgb | null, theme: ChartTheme): string {
  const real = configColor(color, theme);
  const parsed = parseColor(real);
  const behind = background ?? parseColor(theme.surface);
  return real === color || !parsed || !behind ? real : toHex(withContrast(parsed, behind, 4.5));
}

export function ChartTitle({ title }: { title: TableChartConfig['title'] }) {
  if (!title) {
    return null;
  }
  return (
    <Box ta={title.align ?? 'left'}>
      <Text fw={600} fz={16}>
        {title.text}
      </Text>
      {title.subtitle && (
        <Text c="dimmed" fz={13}>
          {title.subtitle}
        </Text>
      )}
    </Box>
  );
}

/** What the two colors of a scale mean, around a middle that isn't 0. */
function ShadeKeys({ keys }: { keys: ShadeKey[] }) {
  const theme = useChartTheme();
  if (keys.length === 0) {
    return null;
  }
  return (
    <Group gap="md">
      {keys.map(({ column, middle, above, below }, i) => (
        <Group key={i} gap="xs">
          {column !== undefined && (
            <Text c="dimmed" fz="xs">
              {column}:
            </Text>
          )}
          {(
            [
              ['Below', below],
              ['Above', above],
            ] as const
          ).map(([side, color]) => (
            <Group key={side} gap={6} wrap="nowrap">
              <Box w={10} h={10} bg={theme[color]} style={{ borderRadius: 2 }} aria-hidden />
              <Text c="dimmed" fz="xs">
                {side} {middle}
              </Text>
            </Group>
          ))}
        </Group>
      ))}
    </Group>
  );
}

/** Row headings stay in place while the matrix scrolls sideways. */
const stickyLeft: CSSProperties = {
  position: 'sticky',
  left: 0,
  zIndex: 1,
  background: 'var(--mantine-color-body)',
  whiteSpace: 'nowrap',
};

/** A heading from the data: null is a value like any other, shown dimmed. */
function Heading({ value }: { value: string | null }) {
  return value === null ? (
    <Text span c="dimmed" fz="sm">
      null
    </Text>
  ) : (
    value
  );
}

/**
 * Draws a matrix as a real table: the values of one column down the side,
 * another's across the top, and a value where they meet.
 */
export function MatrixChart({ chart }: { chart: ResolvedMatrix }) {
  const theme = useChartTheme();
  const { config, totals } = chart;
  const shadeColor = config.shading?.color ?? null;
  const style = (cell: MatrixCell) =>
    cellStyle({ ...cell, key: null, background: null, color: null }, shadeColor, theme);
  return (
    <Stack gap="xs" h="100%">
      <ChartTitle title={config.title} />
      <Box flex={1} mih={0} style={{ overflow: 'auto' }}>
        <Table stickyHeader withTableBorder withColumnBorders aria-label={config.title?.text ?? 'Matrix'} fz="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th style={{ ...stickyLeft, zIndex: 3 }}>
                <Text fw={600} fz="sm">
                  {chart.valueHeading}
                </Text>
                <Text c="dimmed" fz="xs" fw={400}>
                  {chart.rowHeading} by {chart.columnHeading}
                </Text>
              </Table.Th>
              {chart.columns.map((column, c) => (
                <Table.Th key={c} ta="right" style={{ whiteSpace: 'nowrap', verticalAlign: 'bottom' }}>
                  <Heading value={column} />
                </Table.Th>
              ))}
              {totals && (
                <Table.Th ta="right" style={{ verticalAlign: 'bottom' }}>
                  {totals.label}
                </Table.Th>
              )}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {chart.rows.map((row, r) => (
              <Table.Tr key={r}>
                <Table.Th scope="row" fw={500} style={stickyLeft}>
                  <Heading value={row} />
                </Table.Th>
                {chart.cells[r]!.map((cell, c) => (
                  <Table.Td key={c} ta="right" style={style(cell)}>
                    {cell.text}
                  </Table.Td>
                ))}
                {totals && (
                  <Table.Td ta="right" fw={600}>
                    {totals.rows[r]!.text}
                  </Table.Td>
                )}
              </Table.Tr>
            ))}
            {totals && (
              <Table.Tr>
                <Table.Th scope="row" style={stickyLeft}>
                  {totals.label}
                </Table.Th>
                {totals.columns.map((cell, c) => (
                  <Table.Td key={c} ta="right" fw={600}>
                    {cell.text}
                  </Table.Td>
                ))}
                <Table.Td ta="right" fw={700}>
                  {totals.all.text}
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </Box>
      <ShadeKeys keys={chart.shadeKey ? [chart.shadeKey] : []} />
    </Stack>
  );
}
