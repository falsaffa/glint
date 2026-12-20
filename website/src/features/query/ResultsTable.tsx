import { Alert, Group, Pagination, Stack, Table, Text } from '@mantine/core';
import { useState } from 'react';

import type { QueryResult } from './querySlice';

const pageSize = 100;

export function ResultsTable({ result }: { result: QueryResult }) {
  const [page, setPage] = useState(1);
  const { columns, rows, truncated, durationMs } = result;
  const first = (page - 1) * pageSize;
  const count = `${rows.length.toLocaleString()} ${rows.length === 1 ? 'row' : 'rows'}`;

  return (
    <Stack gap="xs">
      {truncated && (
        <Alert color="yellow" title={`Only the first ${count} are shown`}>
          The full result is larger than Glint&apos;s limit. Add a LIMIT or WHERE, or summarize the data.
        </Alert>
      )}
      <Group justify="space-between">
        <Text size="sm" c="dimmed">
          {count} in {(durationMs / 1000).toFixed(2)} s
        </Text>
        {rows.length > pageSize && (
          <Pagination size="sm" total={Math.ceil(rows.length / pageSize)} value={page} onChange={setPage} />
        )}
      </Group>
      {columns.length > 0 && (
        <Table.ScrollContainer minWidth={0} maxHeight={520}>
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
          </Table>
        </Table.ScrollContainer>
      )}
    </Stack>
  );
}
