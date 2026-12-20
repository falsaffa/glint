import { Box, Grid, Group, ScrollArea, Select, Stack, Table, Text, Title } from '@mantine/core';
import { useMemo, useState } from 'react';

import { Chart, ChartProblems } from '../../charts/Chart';
import { ConfigEditor } from '../../charts/ConfigEditor';
import { parseConfig } from '../../charts/validate';
import { resolveChart } from '../../charts/resolve';
import { examples, sampleData } from './samples';

const toJson = (value: unknown) => JSON.stringify(value, null, 2);

/**
 * A public page for trying out chart configs on sample data. It runs entirely
 * in the browser: don't call the API from here.
 */
export default function ChartPlayground() {
  const [example, setExample] = useState(examples[0]!.name);
  const [json, setJson] = useState(() => toJson(examples[0]!.config));
  const [lastGood, setLastGood] = useState(examples[0]!.config);

  const checked = useMemo(() => {
    const parsed = parseConfig(json);
    if (!parsed.ok) {
      return parsed;
    }
    const resolved = resolveChart(parsed.value, sampleData);
    return resolved.ok ? parsed : resolved;
  }, [json]);
  if (checked.ok && checked.value !== lastGood) {
    setLastGood(checked.value);
  }

  return (
    <Stack p="md" gap="md">
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={1} size="h3">
            Chart playground
          </Title>
          <Text size="sm" c="dimmed">
            Edit the JSON to change the chart. Nothing here is saved or sent anywhere.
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
            setJson(toJson(chosen.config));
          }}
        />
      </Group>
      <Grid>
        <Grid.Col span={{ base: 12, md: 5 }}>
          <ConfigEditor value={json} onChange={setJson} data={sampleData} height="calc(100vh - 130px)" />
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 7 }}>
          <Stack>
            {!checked.ok && <ChartProblems problems={checked.problems} />}
            <Box opacity={checked.ok ? 1 : 0.35} aria-hidden={!checked.ok}>
              <Chart config={lastGood} data={sampleData} />
            </Box>
            <SampleTable />
          </Stack>
        </Grid.Col>
      </Grid>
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
