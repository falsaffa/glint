import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Code,
  Container,
  Group,
  Menu,
  NavLink,
  Paper,
  Radio,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Title,
  UnstyledButton,
  useMantineColorScheme,
  type MantineColorScheme,
} from '@mantine/core';
import { useState, type ReactNode } from 'react';

import { usePictureColors } from '../../charts/form/ChartTypePicker';
import { ChartPicture, type PictureType } from '../../components/chartPictures';

/**
 * A public page that shows Glint's design system at work, for deciding how it
 * should look. It runs entirely in the browser: don't call the API from here.
 */
export default function DesignPlayground() {
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  return (
    <Container size="lg" py="xl">
      <Stack gap="xl">
        <Group justify="space-between" align="flex-end">
          <div>
            <Title order={1} size="h2">
              Design playground
            </Title>
            <Text c="dimmed" maw={620}>
              How Glint looks, one idea at a time. The ideas are written up in <Code>docs/design-system/</Code>. Nothing
              here is saved or sent anywhere.
            </Text>
          </div>
          <SegmentedControl
            aria-label="Color scheme"
            value={colorScheme}
            onChange={(value) => setColorScheme(value as MantineColorScheme)}
            data={[
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
              { value: 'auto', label: 'System' },
            ]}
          />
        </Group>
        <Lift />
      </Stack>
    </Container>
  );
}

function Section({ title, children, intro }: { title: string; intro: ReactNode; children: ReactNode }) {
  return (
    <Stack gap="md">
      <div>
        <Title order={3}>{title}</Title>
        <Text size="sm" c="dimmed" maw={680}>
          {intro}
        </Text>
      </div>
      {children}
    </Stack>
  );
}

const states = [
  { label: 'At rest', lift: undefined },
  { label: 'Lifted', lift: 'lifted' },
  { label: 'Pressed', lift: 'pressed' },
] as const;

/** One element in each state, held there, beside a live one to try. */
function Specimen({ name, note, render }: { name: string; note?: string; render: (lift?: string) => ReactNode }) {
  return (
    <Table.Tr>
      <Table.Td>
        <Text size="sm" fw={500}>
          {name}
        </Text>
        {note && (
          <Text size="xs" c="dimmed">
            {note}
          </Text>
        )}
      </Table.Td>
      {states.map((s) => (
        <Table.Td key={s.label} py="lg">
          {render(s.lift)}
        </Table.Td>
      ))}
      <Table.Td py="lg">{render()}</Table.Td>
    </Table.Tr>
  );
}

function Lift() {
  const colors = usePictureColors();
  const [chosen, setChosen] = useState<PictureType>('series');
  return (
    <Stack gap={48}>
      <Section
        title="Lift"
        intro="What you’re about to use comes off the page. Hovering over it, or reaching it with the keyboard, lifts it with a shadow, so it’s clear what a click will do. Pressing pushes it down a little, with a stronger shadow, but it stays off the page. Menus, dialogs, and anything being dragged float above the page for as long as they’re there."
      >
        <Table withRowBorders={false} verticalSpacing="sm" layout="fixed">
          <Table.Thead>
            <Table.Tr>
              <Table.Th w={190} />
              {states.map((s) => (
                <Table.Th key={s.label}>{s.label}</Table.Th>
              ))}
              <Table.Th>Try it</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            <Specimen name="Primary button" render={(lift) => <Button data-lift={lift}>Save</Button>} />
            <Specimen
              name="Default button"
              render={(lift) => (
                <Button variant="default" data-lift={lift}>
                  Share…
                </Button>
              )}
            />
            <Specimen
              name="Light button"
              render={(lift) => (
                <Button variant="light" data-lift={lift}>
                  Run
                </Button>
              )}
            />
            <Specimen
              name="Subtle button"
              note="Has no surface at rest, so it doesn’t lift: it gains a background instead."
              render={(lift) => (
                <Button variant="subtle" data-lift={lift}>
                  Cancel
                </Button>
              )}
            />
            <Specimen
              name="Icon button"
              render={(lift) => (
                <ActionIcon variant="default" size="lg" aria-label="More" data-lift={lift}>
                  ⋯
                </ActionIcon>
              )}
            />
            <Specimen
              name="Disabled"
              note="Never lifts: nothing would happen."
              render={(lift) => (
                <Button disabled data-lift={lift}>
                  Save
                </Button>
              )}
            />
            <Specimen
              name="Card"
              note="A card that opens something."
              render={(lift) => <ChartCard type="pie" name="Sales by city" saved="Ben, today" lift={lift} compact />}
            />
          </Table.Tbody>
        </Table>
      </Section>

      <Section
        title="Cards on a page"
        intro="A grid of charts, as Browse could show them. Move the pointer across the grid: one card at a time comes up to meet it. A card that isn’t clickable, such as the note on the right, never lifts, so lifting is a promise that something will happen."
      >
        <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }} spacing="md">
          <ChartCard type="series" name="Revenue by month" saved="Ada, 2 hours ago" />
          <ChartCard type="pie" name="Sales by city" saved="Ben, today" />
          <ChartCard type="funnel" name="Sign-up funnel" saved="Ada, yesterday" />
          <Paper withBorder p="md" radius="md">
            <Stack gap={6}>
              <Badge variant="light" color="gray" w="fit-content">
                Not clickable
              </Badge>
              <Text size="sm">A card that only shows something stays on the page, with its border and no shadow.</Text>
            </Stack>
          </Paper>
          <ChartCard type="scatter" name="Price against size" saved="Cy, last week" />
          <ChartCard type="matrix" name="Orders by weekday and hour" saved="Ben, last week" />
          <ChartCard type="table" name="Top customers" saved="Ada, in March" />
          <ChartCard type="series" name="Active users" saved="Cy, in March" />
        </SimpleGrid>
      </Section>

      <Section
        title="Rows and lists"
        intro="As in Browse: a folder in the tree, or a row that opens a chart, is highlighted and lifts as one rounded piece. Nothing here has sharp corners, not even a highlight. The open folder is marked by its color."
      >
        <Group align="flex-start" gap="xl" wrap="nowrap">
          <Stack gap={2} w={220} style={{ flexShrink: 0 }}>
            <NavLink component="button" type="button" label="Finance" active />
            <NavLink component="button" type="button" label="Operations" data-lift="lifted" />
            <NavLink component="button" type="button" label="Marketing" />
          </Stack>
          <Table verticalSpacing="sm" withRowBorders={false} style={{ flex: 1 }}>
            <Table.Tbody>
              {[
                { name: 'Revenue by month', kind: 'Bar and line chart', lift: undefined },
                { name: 'Sales by city', kind: 'Pie chart', lift: 'lifted' },
                { name: 'Top customers', kind: 'Table', lift: undefined },
              ].map((row) => (
                <Table.Tr key={row.name} className="glint-lift-row" data-lift={row.lift}>
                  <Table.Td>
                    <Text size="sm" c="blue">
                      {row.name}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" c="dimmed">
                      {row.kind}
                    </Text>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Group>
      </Section>

      <Section
        title="Choosing one of several"
        intro="Radio cards, as in Choose a chart type. The one under the pointer lifts, and the chosen one stays marked by its color, not by a shadow: lift means about to, not already."
      >
        <Radio.Group value={chosen} onChange={(value) => setChosen(value as PictureType)} aria-label="Chart type">
          <SimpleGrid cols={{ base: 2, sm: 3, md: 6 }} spacing="md">
            {(['series', 'pie', 'scatter', 'funnel', 'matrix', 'table'] as const).map((type) => (
              <Radio.Card
                key={type}
                value={type}
                radius="md"
                p="sm"
                aria-label={type}
                style={
                  type === chosen
                    ? {
                        borderColor: 'var(--mantine-primary-color-filled)',
                        background: 'var(--mantine-primary-color-light)',
                      }
                    : undefined
                }
              >
                <Stack gap={4} align="center">
                  <ChartPicture type={type} colors={colors} width={90} />
                  <Text size="sm" fw={600} tt="capitalize">
                    {type}
                  </Text>
                </Stack>
              </Radio.Card>
            ))}
          </SimpleGrid>
        </Radio.Group>
      </Section>

      <Section
        title="Floating"
        intro="Menus, dialogs, and a dashboard box being dragged are off the page for as long as they’re there, at the highest level. They share one shadow, so the page has one sense of height."
      >
        <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="xl">
          <Stack gap="xs">
            <Text size="xs" c="dimmed">
              A dashboard box at rest
            </Text>
            <DashboardBoxSample colors={colors} />
          </Stack>
          <Stack gap="xs">
            <Text size="xs" c="dimmed">
              The same box, picked up
            </Text>
            <DashboardBoxSample colors={colors} lift="floating" />
          </Stack>
          <Stack gap="xs">
            <Text size="xs" c="dimmed">
              A menu
            </Text>
            <Group>
              <Menu position="bottom-start" withinPortal={false}>
                <Menu.Target>
                  <Button variant="default">Open the menu</Button>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item>Rename…</Menu.Item>
                  <Menu.Item>Move…</Menu.Item>
                  <Menu.Item>Share…</Menu.Item>
                  <Menu.Divider />
                  <Menu.Item color="red">Delete…</Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </Group>
          </Stack>
        </SimpleGrid>
      </Section>
    </Stack>
  );
}

interface ChartCardProps {
  type: PictureType;
  name: string;
  saved: string;
  lift?: string;
  compact?: boolean;
}

/** A chart as a clickable card: its picture, its name, and who saved it last. */
function ChartCard({ type, name, saved, lift, compact }: ChartCardProps) {
  const colors = usePictureColors();
  return (
    <UnstyledButton
      className="glint-lift glint-card"
      data-lift={lift}
      p={compact ? 'sm' : 'md'}
      w={compact ? 200 : undefined}
      style={{
        border: '1px solid var(--mantine-color-default-border)',
        borderRadius: 'var(--mantine-radius-md)',
        background: 'var(--mantine-color-body)',
      }}
    >
      <Stack gap="xs">
        <Box
          py={compact ? 4 : 'sm'}
          style={{
            display: 'flex',
            justifyContent: 'center',
            background: 'var(--mantine-color-default-hover)',
            borderRadius: 'var(--mantine-radius-sm)',
          }}
        >
          <ChartPicture type={type} colors={colors} width={compact ? 80 : 120} />
        </Box>
        <div>
          <Text size="sm" fw={600} truncate>
            {name}
          </Text>
          <Text size="xs" c="dimmed">
            Saved by {saved}
          </Text>
        </div>
      </Stack>
    </UnstyledButton>
  );
}

function DashboardBoxSample({ colors, lift }: { colors: ReturnType<typeof usePictureColors>; lift?: string }) {
  return (
    <Paper withBorder p="sm" className="glint-lift glint-card" data-lift={lift}>
      <Text size="sm" fw={600}>
        Revenue by month
      </Text>
      <Text size="xs" c="dimmed" mb="xs">
        All stores, this year
      </Text>
      <ChartPicture type="series" colors={colors} width={220} />
    </Paper>
  );
}
