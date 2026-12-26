import { Box, Loader, Table } from '@mantine/core';
import { lazy, Suspense } from 'react';

import type { Block, TableCell } from './documentSlice';
import { textWidth } from './FigureRow';

const Markdown = lazy(() => import('../../components/Markdown'));

type TableBlock = Extract<Block, { kind: 'table' }>;

/**
 * A table in a document, as wide as the text, framed, with its header row
 * and column shaded, as design/table.css draws it. Each cell is a line of
 * inline Markdown, lined up as it was written.
 */
export function DocumentTable({ block, mt }: { block: TableBlock; mt?: string }) {
  const { headerRow, headerColumn, rows } = block;
  const [head, body] = headerRow ? [rows[0], rows.slice(1)] : [undefined, rows];
  const cell = (c: TableCell, column: number, header: 'col' | 'row' | null) => {
    const Cell = header ? Table.Th : Table.Td;
    return (
      <Cell key={column} scope={header ?? undefined} style={{ textAlign: c.align || undefined }}>
        <Suspense fallback={<Loader size="xs" aria-label="Loading text" />}>
          <Markdown text={c.markdown} inline />
        </Suspense>
      </Cell>
    );
  };
  return (
    <Box className="glint-table-scroll" w="100%" maw={textWidth} mt={mt}>
      <Table w="100%" className="glint-table" withRowBorders={false}>
        {head && (
          <Table.Thead>
            <Table.Tr>{head.map((c, column) => cell(c, column, 'col'))}</Table.Tr>
          </Table.Thead>
        )}
        {body.length > 0 && (
          <Table.Tbody>
            {body.map((cells, row) => (
              <Table.Tr key={row}>
                {cells.map((c, column) => cell(c, column, headerColumn && column === 0 ? 'row' : null))}
              </Table.Tr>
            ))}
          </Table.Tbody>
        )}
      </Table>
    </Box>
  );
}
