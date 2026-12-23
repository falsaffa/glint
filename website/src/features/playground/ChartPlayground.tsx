import { Box, Flex, Group, ScrollArea, Select, Stack, Table, Text, Title } from '@mantine/core';
import { useMemo, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';

import { ChartEditor } from '../../charts/ChartEditor';
import { ChartPreview } from '../../charts/ChartPreview';
import { checkDraft, draftFromConfig } from '../../charts/draft';
import type { ChartData } from '../../charts/resolve';
import { examples, type Example } from '../../charts/samples/examples';
import { BackLink } from '../../components/BackLink';
import { ColorSchemeSwitch } from './ColorSchemeSwitch';

/**
 * A public page for trying out one example's chart config on its made-up data.
 * It runs entirely in the browser: don't call the API from here.
 */
export default function ChartPlayground() {
  const { exampleId } = useParams();
  const example = examples.find(({ id }) => id === exampleId);
  // Each example starts afresh, with its own config.
  return example ? <ExampleEditor key={example.id} example={example} /> : <Navigate to="/playground/charts" replace />;
}

function ExampleEditor({ example: { id, about, config, data } }: { example: Example }) {
  const navigate = useNavigate();
  const [draft, setDraft] = useState(() => draftFromConfig(config));
  const checked = useMemo(() => checkDraft(draft, data), [draft, data]);

  return (
    <Stack p="md" gap="md" h={{ md: '100dvh' }}>
      <Group justify="space-between" align="flex-end">
        <Group gap="xs" wrap="nowrap">
          <BackLink to="/playground/charts" label="Back to every chart" />
          <div>
            <Title order={1} size="h3">
              Chart playground
            </Title>
            <Text size="sm" c="dimmed">
              {about} Nothing here is saved or sent anywhere.
            </Text>
          </div>
        </Group>
        <Group align="flex-end">
          <ColorSchemeSwitch />
          <Select
            label="Example"
            data={examples.map((item) => ({ value: item.id, label: item.name }))}
            value={id}
            allowDeselect={false}
            onChange={(next) => void navigate(`/playground/charts/${next}`)}
          />
        </Group>
      </Group>
      {/* On narrow screens, the editor goes below the chart. */}
      <Flex direction={{ base: 'column-reverse', md: 'row' }} gap="md" flex={1} mih={0}>
        <Box flex="none" w={{ md: '33.333%' }}>
          <ChartEditor draft={draft} data={data} problems={checked.problems} onChange={setDraft} />
        </Box>
        <Stack gap="sm" flex={1} miw={0} style={{ overflowY: 'auto' }}>
          <ChartPreview checked={checked} height={420} />
          <SampleTable data={data} />
        </Stack>
      </Flex>
    </Stack>
  );
}

/** Showing thousands of rows would slow the page down for nothing. */
const rowsShown = 100;

function SampleTable({ data }: { data: ChartData }) {
  const more = data.rows.length > rowsShown;
  return (
    <ScrollArea>
      <Table striped withTableBorder verticalSpacing={4} captionSide="top">
        <Table.Caption>
          {more ? `Sample data: the first ${rowsShown} of ${data.rows.length.toLocaleString()} rows` : 'Sample data'}
        </Table.Caption>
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
          {data.rows.slice(0, rowsShown).map((row, i) => (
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
