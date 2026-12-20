import { Alert, Box, Grid, Group, ScrollArea, SegmentedControl, Select, Stack, Table, Text, Title } from '@mantine/core';
import { useCallback, useMemo, useState } from 'react';

import { Chart, ChartProblems } from '../../charts/Chart';
import type { ChartConfig } from '../../charts/config';
import { ConfigEditor } from '../../charts/ConfigEditor';
import { ChartForm } from '../../charts/form/ChartForm';
import { resolveChart } from '../../charts/resolve';
import { parseConfig, validateConfig, type Problem } from '../../charts/validate';
import { examples, sampleData } from './samples';

const noProblems: Problem[] = [];
const toJson = (value: unknown) => JSON.stringify(value, null, 2);

/**
 * A public page for trying out chart configs on sample data. It runs entirely
 * in the browser: don't call the API from here.
 */
export default function ChartPlayground() {
  const [example, setExample] = useState(examples[0]!.name);
  const [view, setView] = useState('form');
  // The JSON is what counts. The form edits `config`, which is the last JSON
  // that fit the format, or whatever the form itself has just produced.
  const [json, setJson] = useState(() => toJson(examples[0]!.config));
  const [config, setConfig] = useState(examples[0]!.config);
  const [formIsCurrent, setFormIsCurrent] = useState(true);
  const [lastDrawn, setLastDrawn] = useState(config);

  const editJson = useCallback((text: string) => {
    setJson(text);
    const parsed = parseConfig(text);
    setFormIsCurrent(parsed.ok);
    if (parsed.ok) {
      setConfig(parsed.value);
    }
  }, []);

  const editForm = useCallback((next: ChartConfig) => {
    // Validating also puts the fields in their usual order.
    const valid = validateConfig(next);
    const tidy = valid.ok ? valid.value : next;
    setConfig(tidy);
    setJson(toJson(tidy));
    setFormIsCurrent(true);
  }, []);

  const checked = useMemo(() => {
    const parsed = parseConfig(json);
    if (!parsed.ok) {
      return parsed;
    }
    const resolved = resolveChart(parsed.value, sampleData);
    return resolved.ok ? parsed : resolved;
  }, [json]);
  if (checked.ok && checked.value !== lastDrawn) {
    setLastDrawn(checked.value);
  }
  const problems = checked.ok ? noProblems : checked.problems;

  return (
    <Stack p="md" gap="md">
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
            editForm(chosen.config);
          }}
        />
      </Group>
      <Grid>
        <Grid.Col span={{ base: 12, md: 5 }}>
          <Stack gap="sm">
            <SegmentedControl
              aria-label="Edit with"
              data={[
                { value: 'form', label: 'Form' },
                { value: 'json', label: 'JSON' },
              ]}
              value={view}
              onChange={setView}
            />
            {view === 'json' && (
              <ConfigEditor value={json} onChange={editJson} data={sampleData} height="calc(100vh - 180px)" />
            )}
            {view === 'form' && !formIsCurrent && (
              <Alert color="yellow" title="The JSON has a mistake in it">
                Fix it in the JSON view to go on using the form.
              </Alert>
            )}
            {view === 'form' && formIsCurrent && (
              <ScrollArea h="calc(100vh - 180px)" type="auto" offsetScrollbars>
                <ChartForm key={example} config={config} data={sampleData} problems={problems} onChange={editForm} />
              </ScrollArea>
            )}
          </Stack>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 7 }}>
          <Stack>
            {!checked.ok && <ChartProblems problems={problems} />}
            <Box opacity={checked.ok ? 1 : 0.35} aria-hidden={!checked.ok}>
              <Chart config={lastDrawn} data={sampleData} />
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
