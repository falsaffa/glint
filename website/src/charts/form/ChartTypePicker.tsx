import { Group, Modal, Radio, SimpleGrid, Stack, Text, UnstyledButton } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';

import { ChartPicture, type PictureColors } from '../../components/chartPictures';
import { useChartTheme } from '../ChartColorsProvider';
import type { ChartType } from '../config';

/** Each type of chart, in the order they're offered, with what it's for. */
export const chartTypes: { value: ChartType; label: string; description: string }[] = [
  { value: 'series', label: 'Bar and line', description: 'Compare values across categories or over time.' },
  {
    value: 'number',
    label: 'Number',
    description: 'One value that matters, with what it compares to or how it got there.',
  },
  { value: 'pie', label: 'Pie', description: 'Show how parts make up a whole.' },
  { value: 'treemap', label: 'Treemap', description: 'Compare many parts of a whole, by size.' },
  { value: 'scatter', label: 'Scatter', description: 'See how two numbers relate, one point per row.' },
  { value: 'distribution', label: 'Distribution', description: 'See how values spread out, and where most are.' },
  { value: 'funnel', label: 'Funnel', description: 'Follow how many make it through each step.' },
  { value: 'ab-test', label: 'A/B test', description: 'Compare groups in a test, and see if the difference is real.' },
  { value: 'matrix', label: 'Matrix', description: 'Cross two columns, with a value where they meet.' },
  { value: 'table', label: 'Table', description: 'The results as a table, with formats and colors.' },
];

/** The colors chart pictures are drawn in, from the chart theme for light or dark mode. */
export function usePictureColors(): PictureColors {
  const theme = useChartTheme();
  return { palette: theme.palette, line: theme.axisLine, muted: theme.gridLine };
}

/**
 * The chart's type, as a card with its picture and description. Clicking it
 * opens a window with a large card for each type, to choose another.
 */
export function ChartTypeCard({ type, onChange }: { type: ChartType; onChange: (type: ChartType) => void }) {
  const [opened, { open, close }] = useDisclosure(false);
  const colors = usePictureColors();
  const current = chartTypes.find((item) => item.value === type) ?? chartTypes[0]!;
  return (
    <>
      <UnstyledButton
        className="glint-lift glint-card"
        onClick={open}
        data-path="type"
        aria-haspopup="dialog"
        aria-label={`Chart type: ${current.label}. Change`}
        p="xs"
        style={{
          border: '1px solid var(--mantine-color-default-border)',
          borderRadius: 'var(--mantine-radius-default)',
        }}
      >
        <Group gap="sm" wrap="nowrap">
          <ChartPicture type={current.value} colors={colors} width={54} />
          <Stack gap={0} flex={1} miw={0}>
            <Text size="xs" c="dimmed">
              Chart type
            </Text>
            <Text fw={600} size="sm">
              {current.label}
            </Text>
            <Text size="xs" c="dimmed" truncate>
              {current.description}
            </Text>
          </Stack>
          <Text size="sm" c="var(--mantine-color-anchor)" fw={500}>
            Change
          </Text>
        </Group>
      </UnstyledButton>
      {opened && (
        <ChartTypePicker
          type={type}
          colors={colors}
          onClose={close}
          onChoose={(next) => {
            close();
            onChange(next);
          }}
        />
      )}
    </>
  );
}

interface PickerProps {
  type: ChartType;
  colors: PictureColors;
  onChoose: (type: ChartType) => void;
  onClose: () => void;
}

function ChartTypePicker({ type, colors, onChoose, onClose }: PickerProps) {
  return (
    <Modal
      opened
      onClose={onClose}
      title="Choose a chart type"
      size="xl"
      centered
      closeButtonProps={{ 'aria-label': 'Close' }}
    >
      <Radio.Group value={type} onChange={(value) => onChoose(value as ChartType)} aria-label="Chart type">
        <SimpleGrid cols={{ base: 1, xs: 2, sm: 3 }} spacing="md">
          {chartTypes.map((item) => (
            <Radio.Card
              key={item.value}
              value={item.value}
              radius="md"
              p="md"
              aria-label={item.label}
              pos="relative"
              style={
                item.value === type
                  ? {
                      borderColor: 'var(--mantine-primary-color-filled)',
                      background: 'var(--mantine-primary-color-light)',
                    }
                  : undefined
              }
            >
              <Radio.Indicator size="xs" pos="absolute" top={10} right={10} />
              <Stack gap={6} align="center">
                <ChartPicture type={item.value} colors={colors} width={132} />
                <Text fw={600}>{item.label}</Text>
                <Text size="sm" c="dimmed" ta="center">
                  {item.description}
                </Text>
              </Stack>
            </Radio.Card>
          ))}
        </SimpleGrid>
      </Radio.Group>
    </Modal>
  );
}
