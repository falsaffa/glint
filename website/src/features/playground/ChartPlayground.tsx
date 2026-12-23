import { Box, Flex, Group, ScrollArea, Select, Stack, Table, Tabs, Text, Title } from '@mantine/core';
import { useMemo, useState } from 'react';

import { firstSettings, type Span } from '../../charts/analyze/analysis';
import { AnalyzePanel } from '../../charts/analyze/AnalyzePanel';
import { hourNow } from '../../charts/analyze/clock';
import { ChartEditor } from '../../charts/ChartEditor';
import { ChartPreview } from '../../charts/ChartPreview';
import { checkDraft, draftFromConfig } from '../../charts/draft';
import type { ChartData } from '../../charts/resolve';
import { examples, sampleData } from './samples';

/**
 * A public page for trying out chart configs on sample data. It runs entirely
 * in the browser: don't call the API from here.
 */
export default function ChartPlayground() {
  const [example, setExample] = useState(examples[0]!.name);
  const [draft, setDraft] = useState(() => draftFromConfig(examples[0]!.config));
  const data = examples.find((item) => item.name === example)!.data ?? sampleData;
  const [tab, setTab] = useState<string | null>('chart');
  const [settings, setSettings] = useState(firstSettings);
  const [marked, setMarked] = useState<Span | null>(null);
  const now = hourNow();
  const analyze = useMemo(() => ({ settings, now, marked }), [settings, now, marked]);
  const checked = useMemo(() => checkDraft(draft, data), [draft, data]);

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
            setSettings(firstSettings);
            setMarked(null);
          }}
        />
      </Group>
      {/* On narrow screens, the editor goes below the chart. */}
      <Flex direction={{ base: 'column-reverse', md: 'row' }} gap="md" flex={1} mih={0}>
        <Box flex="none" w={{ md: '33.333%' }}>
          <Tabs value={tab} onChange={setTab} h="100%" display="flex" style={{ flexDirection: 'column' }}>
            <Tabs.List>
              <Tabs.Tab value="chart">Chart</Tabs.Tab>
              <Tabs.Tab value="analyze">Analyze</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="chart" pt="sm" flex={1} mih={0}>
              <ChartEditor draft={draft} data={data} problems={checked.problems} onChange={setDraft} />
            </Tabs.Panel>
            <Tabs.Panel value="analyze" pt="sm" flex={1} mih={0}>
              {tab === 'analyze' && checked.drawable && (
                <AnalyzePanel
                  {...checked.drawable}
                  now={now}
                  settings={settings}
                  onChange={setSettings}
                  marked={marked}
                  onMark={setMarked}
                />
              )}
            </Tabs.Panel>
          </Tabs>
        </Box>
        <Stack gap="sm" flex={1} miw={0} style={{ overflowY: 'auto' }}>
          <ChartPreview checked={checked} height={420} analyze={tab === 'analyze' ? analyze : null} />
          <SampleTable data={data} />
        </Stack>
      </Flex>
    </Stack>
  );
}

function SampleTable({ data }: { data: ChartData }) {
  return (
    <ScrollArea>
      <Table striped withTableBorder verticalSpacing={4} captionSide="top">
        <Table.Caption>Sample data</Table.Caption>
        <Table.Thead>
          <Table.Tr>
            {data.columns.map((column) => (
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
          {data.rows.map((row, i) => (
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
