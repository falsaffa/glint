import { Box, Group, ScrollArea, Select, Stack, Table, Text, Title } from '@mantine/core';
import { useState } from 'react';

import ChartBuilder from '../../charts/ChartBuilder';
import { draftFromConfig } from '../../charts/draft';
import { examples, sampleData } from './samples';

/**
 * A public page for trying out chart configs on sample data. It runs entirely
 * in the browser: don't call the API from here.
 */
export default function ChartPlayground() {
  const [example, setExample] = useState(examples[0]!.name);
  const [draft, setDraft] = useState(() => draftFromConfig(examples[0]!.config));

  return (
    <Stack p="md" gap="md" h={{ md: '100dvh' }}>
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={1} size="h3">
            Chart playground
          </Title>
          <Text size="sm" c="dimmed">
            Change the form or the JSON to change the chart. Nothing here is saved or sent anywhere.
          </Text>
        </div>
        <Select
          label="Example"
          data={examples.map(({ name }) => name)}
          value={example}
          allowDeselect={false}
          onChange={(name) => {
            const chosen = examples.find((item) => item.name === name)!;
            setExample(chosen.name);
            setDraft(draftFromConfig(chosen.config));
          }}
        />
      </Group>
      <Box flex={1} mih={0}>
        <ChartBuilder draft={draft} data={sampleData} onChange={setDraft}>
          <SampleTable />
        </ChartBuilder>
      </Box>
    </Stack>
  );
}

function SampleTable() {
  return (
    <ScrollArea>
      <Table striped withTableBorder verticalSpacing={4} captionSide="top">
        <Table.Caption>Sample data</Table.Caption>
        <Table.Thead>
          <Table.Tr>
            {sampleData.columns.map((column) => (
              <Table.Th key={column.name}>
                {column.name}
                <Text size="xs" c="dimmed">
                  {column.type}
                </Text>
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {sampleData.rows.map((row, i) => (
            <Table.Tr key={i}>
              {row.map((value, j) => (
                <Table.Td key={j} style={{ whiteSpace: 'nowrap' }}>{value ?? <Text size="sm" c="dimmed" fs="italic">null</Text>}</Table.Td>
              ))}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </ScrollArea>
  );
}
