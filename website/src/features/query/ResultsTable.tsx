import { Group, Pagination, ScrollArea, Stack, Table, Text } from '@mantine/core';
import { useState } from 'react';

import { TotalsRow } from '../../charts/TableChart';
import { CutOffWarning } from './CutOffWarning';
import type { QueryResult } from './querySlice';

const pageSize = 100;

/** Shows query results in pages. It fills the height of its parent. */
export function ResultsTable({ result }: { result: QueryResult }) {
  const [page, setPage] = useState(1);
  const { columns, rows, totals, truncated } = result;
  const first = (page - 1) * pageSize;

  return (
    <Stack gap="xs" h="100%">
      {columns.length > 0 && (
        // The key scrolls back to the top on a new page.
        <ScrollArea key={page} flex={1} mih={0} type="auto">
          <Table striped withTableBorder stickyHeader>
            <Table.Thead>
              <Table.Tr>
                {columns.map((column, i) => (
                  <Table.Th key={i}>
                    {column.name}
                    <Text size="xs" c="dimmed">
                      {column.type}
                    </Text>
                  </Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.slice(first, first + pageSize).map((row, i) => (
                <Table.Tr key={first + i}>
                  {row.map((value, j) => (
                    <Table.Td key={j}>
                      {value === null ? (
                        <Text size="sm" c="dimmed" fs="italic">
                          null
                        </Text>
                      ) : (
                        <Text size="sm" maw={420} truncate title={value}>
                          {value}
                        </Text>
                      )}
                    </Table.Td>
                  ))}
                </Table.Tr>
              ))}
            </Table.Tbody>
            {totals && <TotalsRow values={totals} />}
          </Table>
        </ScrollArea>
      )}
      {(truncated || rows.length > pageSize) && (
        <Group gap="sm">
          {truncated && <CutOffWarning rows={rows.length} />}
          {rows.length > pageSize && (
            <Pagination
              ml="auto"
              size="sm"
              total={Math.ceil(rows.length / pageSize)}
              value={page}
              onChange={setPage}
            />
          )}
        </Group>
      )}
    </Stack>
  );
}
