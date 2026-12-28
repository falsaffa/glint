import {
  AccordionChevron,
  ActionIcon,
  Anchor,
  Badge,
  Box,
  Button,
  Code,
  Container,
  Group,
  Loader,
  Menu,
  NavLink,
  Paper,
  Radio,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  UnstyledButton,
  useComputedColorScheme,
} from '@mantine/core';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';

import { usePictureColors } from '../../charts/form/ChartTypePicker';
import { chartThemes } from '../../charts/theme';
import { Callout, type CalloutKind } from '../../components/Callout';
import { ChartPicture, type PictureType } from '../../components/chartPictures';
import Markdown from '../../components/Markdown';
import { Glow } from '../../components/Glow';
import { SearchIcon } from '../../components/icons';
import { ToggleIconButton } from '../../components/ToggleIconButton';
import { Brand, Mark } from '../../design/brand';
import { DocumentTable } from '../documents/DocumentTable';
import type { Block } from '../documents/documentSlice';
import { ClearHalf } from '../filters/ClearHalf';
import { Backdrop } from '../home/Backdrop';
import { greeting, sayings, type TimeOfDay } from '../home/greetings';
import { sampleTables } from '../schema/samples';
import SchemaDiagram from '../schema/SchemaDiagram';
import { ColorSchemeSwitch } from './ColorSchemeSwitch';

/**
 * A public page that shows Glint's design system at work, for deciding how it
 * should look. It runs entirely in the browser: don't call the API from here.
 */
export default function DesignPlayground() {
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
              here is saved or sent anywhere. The charts themselves are in the{' '}
              <Anchor component={Link} to="/playground/charts" inherit>
                chart playground
              </Anchor>
              .
            </Text>
          </div>
          <ColorSchemeSwitch />
        </Group>
        <Brands />
        <Foundations />
        <Lift />
        <Backdrops />
        <Glows />
        <Diagrams />
      </Stack>
    </Container>
  );
}

const markdownSample = `# This quarter

Sales are **up**, mostly in *Leeds*. See [the plan](https://example.com/plan) for ~~all~~ most of the reasons.

## What's next

- Open the York store
  - Hire two people
- Order more of \`SKU-114\`

- [x] Agree the budget
- [ ] Choose a date

### How it's worked out

> Refunds are counted in the month of the sale, not of the refund.

\`\`\`sql
SELECT date_trunc('month', sold_at) AS month, sum(total - refunded) AS revenue FROM orders GROUP BY 1
\`\`\`

| Store | Target | Sales |
|---|--:|--:|
| Leeds | 40,000 | 46,200 |
| York | 25,000 | 24,100 |

---

1. HTML stays as typed: <b>bold</b>
2. An image is only a link: ![Floor plan](https://example.com/plan.png)`;

const callouts: { kind: CalloutKind; title: string; text: string }[] = [
  { kind: 'error', title: 'This chart’s query failed', text: 'The column “place” doesn’t exist.' },
  { kind: 'warning', title: 'This shows only the first 10,000 rows', text: 'The query returns more, so the totals may be wrong.' },
  { kind: 'info', title: 'Use a read-only database user', text: 'Glint only reads, but a read-only user makes sure of it.' },
  { kind: 'success', title: 'Glint can connect', text: 'It can read 24 tables.' },
];

const swatches = ['glint', 'gray', 'red', 'yellow', 'green', 'blue'] as const;
const swatchUse: Record<(typeof swatches)[number], string> = {
  glint: 'Glint itself: links, the main button, what’s chosen',
  gray: 'Everything ordinary: text, lines, quiet buttons',
  red: 'Removing or deleting, and errors',
  yellow: 'Warnings, and favorites',
  green: 'Success',
  blue: 'Information',
};

const typeScale = [
  { order: 1, use: 'A page’s title', sample: 'Finance' },
  { order: 2, use: 'A section of a page', sample: 'Charts in this folder' },
  { order: 3, use: 'A group within a section', sample: 'Who can see it' },
  { order: 4, use: 'A card or a dialog', sample: 'Revenue by month' },
] as const;

/** Glint's mark and its loader. */
function Brands() {
  return (
    <Stack gap={48}>
      <Section
        title="Brand"
        intro="A glint of light, a four-pointed star, on a violet tile. Glint’s name beside it is always text on the page, never part of a picture."
      >
        <Group gap="xl">
          {[16, 24, 44, 64].map((size) => (
            <Mark key={size} size={size} />
          ))}
          <Brand />
        </Group>
      </Section>
      <Section
        title="Loading"
        intro="The same star over a wave of dots that light passes along. Below 30 pixels, there are fewer dots, and larger, so they can still be seen. On a button, it takes the color of the button’s text. For people who ask for less motion, it stays still."
      >
        <Stack>
          <Group gap="xl">
            {(['xl', 'lg', 'md', 'sm', 'xs', 12] as const).map((size) => (
              <Loader key={size} size={size} aria-label={`A loader, size ${size}`} />
            ))}
          </Group>
          <Group>
            <Button loading>Save chart</Button>
            <Button loading variant="default">
              Save chart
            </Button>
            <Button loading size="xs">
              Save chart
            </Button>
            <Button loading color="red">
              Delete chart
            </Button>
            <ActionIcon loading variant="default" aria-label="Refresh" />
          </Group>
        </Stack>
      </Section>
    </Stack>
  );
}

/** Color, callouts, and type: what everything else is drawn with. */
function Foundations() {
  const [closed, setClosed] = useState(false);
  const chartPalette = chartThemes[useComputedColorScheme('light')].palette;
  return (
    <Stack gap={48}>
      <Section
        title="Color"
        intro="One color of Glint’s own, a violet between Mantine’s violet and grape, for what Glint does: links, the main button, and what’s chosen. Charts start with it too, so a chart is Glint’s from its first series. Everything else is gray, and the other colors each have one meaning."
      >
        <Stack gap="xs">
          {swatches.map((name) => (
            <Group key={name} gap="md" wrap="nowrap">
              <Text size="sm" fw={500} w={70}>
                {name}
              </Text>
              <Group gap={0} wrap="nowrap" style={{ borderRadius: 'var(--mantine-radius-md)', overflow: 'hidden' }}>
                {Array.from({ length: 10 }, (_, shade) => (
                  <Box key={shade} w={36} h={28} bg={`${name}.${shade}`} title={`${name}.${shade}`} />
                ))}
              </Group>
              <Text size="xs" c="dimmed">
                {swatchUse[name]}
              </Text>
            </Group>
          ))}
        </Stack>
        <Group gap="md" wrap="nowrap">
          <Text size="sm" fw={500} w={70}>
            charts
          </Text>
          <Group gap={0} wrap="nowrap" style={{ borderRadius: 'var(--mantine-radius-md)', overflow: 'hidden' }}>
            {chartPalette.map((color) => (
              <Box key={color} w={36} h={28} bg={color} title={color} />
            ))}
          </Group>
          <Text size="xs" c="dimmed">
            Series, in this order, never cycled. Past eight, gray.
          </Text>
        </Group>
        <Group gap="sm">
          <Button>Run</Button>
          <Button variant="default">Cancel</Button>
          <Button variant="light">Share…</Button>
          <Anchor href="#color" size="sm">
            A link
          </Anchor>
          <Badge>Chosen</Badge>
        </Group>
      </Section>

      <Section
        title="Callouts"
        intro="A box on the page with something to know. There are four, and each has one color and one icon, so it can be told apart without its color."
      >
        <SimpleGrid cols={{ base: 1, sm: 2 }} maw={920}>
          {callouts.map(({ kind, title, text }) => (
            <Callout key={kind} kind={kind} title={title}>
              {text}
            </Callout>
          ))}
        </SimpleGrid>
        <Text size="sm" c="dimmed">
          Without a title, with less space around it, and one that can be closed:
        </Text>
        <Stack gap="xs" maw={520}>
          <Callout kind="info">Every user is in Everyone, including new ones.</Callout>
          <Callout kind="warning" p="xs">
            This chart’s database connection was deleted. Choose a database under Connection to run it.
          </Callout>
          {closed ? (
            <Button variant="default" size="xs" onClick={() => setClosed(false)} style={{ alignSelf: 'flex-start' }}>
              Show it again
            </Button>
          ) : (
            <Callout kind="error" title="Nothing changed" withCloseButton closeButtonLabel="Dismiss" onClose={() => setClosed(true)}>
              Someone else changed this group. Open it again to see how it is now.
            </Callout>
          )}
        </Stack>
      </Section>

      <Section
        title="Type"
        intro="Inter, served with Glint rather than fetched from elsewhere, so it looks the same everywhere and an instance calls no one else. Headings are semibold and a little tight. Figures in tables line up in columns."
      >
        <Stack gap="sm">
          {typeScale.map((t) => (
            <Group key={t.order} gap="xl" wrap="nowrap" align="baseline">
              <Text size="xs" c="dimmed" w={170} style={{ flexShrink: 0 }}>
                Heading {t.order}: {t.use}
              </Text>
              <Title order={t.order}>{t.sample}</Title>
            </Group>
          ))}
          <Group gap="xl" wrap="nowrap" align="baseline">
            <Text size="xs" c="dimmed" w={170} style={{ flexShrink: 0 }}>
              Body
            </Text>
            <Text maw={560}>
              Glint answers questions about your business from your own data. Ask in words, or write SQL.
            </Text>
          </Group>
          <Group gap="xl" wrap="nowrap" align="baseline">
            <Text size="xs" c="dimmed" w={170} style={{ flexShrink: 0 }}>
              Small and muted
            </Text>
            <Text size="sm" c="dimmed">
              Ada, Dec 22, 2026, 1:00 PM
            </Text>
          </Group>
        </Stack>
        <Table maw={360} withTableBorder>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>City</Table.Th>
              <Table.Th ta="right">Sales</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {[
              ['Riyadh', '1,111,980'],
              ['Jeddah', '908,417'],
              ['Dammam', '71,206'],
            ].map(([city, sales]) => (
              <Table.Tr key={city}>
                <Table.Td>{city}</Table.Td>
                <Table.Td ta="right">{sales}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Section>

      <Section
        title="Text in Markdown"
        intro="What people write on a dashboard. Headings go one step down, so none outranks the dashboard’s own name. It sits straight on the page, with no border or background."
      >
        <Box maw={680}>
          <Markdown text={markdownSample} />
        </Box>
      </Section>

      <Section
        title="Tables in text"
        intro="Framed, with a line between rows, and the header row, the header column, or both, shaded. Each cell lines up as it was written. Markdown’s tables have a header row alone; a document’s can have either."
      >
        <SimpleGrid cols={{ base: 1, md: 2 }} maw={1040}>
          <DocumentTable block={tableSample(true, false)} />
          <DocumentTable block={tableSample(true, true)} />
          <DocumentTable block={tableSample(false, true)} />
          <DocumentTable block={tableSample(false, false)} />
        </SimpleGrid>
      </Section>
    </Stack>
  );
}

/** A document's table, with or without its headers, for the table section. */
function tableSample(headerRow: boolean, headerColumn: boolean): Extract<Block, { kind: 'table' }> {
  const rows: [string, string, string][] = [
    ['Store', 'Target', 'Sales'],
    ['Leeds', '40,000', '46,200'],
    ['York', '25,000', '24,100'],
  ];
  return {
    kind: 'table',
    id: `${headerRow}-${headerColumn}`,
    headerRow,
    headerColumn,
    rows: rows.map((cells) =>
      cells.map((markdown, i) => ({ markdown, align: i === 0 ? ('' as const) : ('right' as const) })),
    ),
  };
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

const times = Object.keys(sayings) as TimeOfDay[];

/** A database's tables, as in Schema, on a made-up shop. */
function Diagrams() {
  const [chosen, setChosen] = useState<string | null>(null);
  return (
    <Section
      title="Diagram"
      intro="A database’s tables, joined where one refers to another. Click one to see what it connects to, or a foreign key to go to the table it refers to."
    >
      <Box h={460}>
        <SchemaDiagram tables={sampleTables} found={null} wanted="" chosen={chosen} onChoose={setChosen} onFollow={(_, to) => setChosen(to)} />
      </Box>
    </Section>
  );
}

/** The home page's backdrop at every time of day, and all it can say. */
function Backdrops() {
  return (
    <Section
      title="Backdrop"
      intro="The home page has an abstract background: a sea of dots in Glint’s violet, rolling slowly away under the greeting, and a soft light over it that follows the time of day. It keeps still for anyone who asks for less motion. Apart from the Context page’s glow, every other page stays plain, so that charts are the only color on it."
    >
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        {times.map((time) => (
          <Paper key={time} withBorder radius="md" style={{ overflow: 'hidden' }}>
            <Box pos="relative" h={300} style={{ overflow: 'hidden', isolation: 'isolate' }}>
              {/* Cut off where it has faded out. */}
              <Box pos="absolute" inset="0 0 auto" h={420} style={{ zIndex: -1 }}>
                <Backdrop time={time} />
              </Box>
              <Stack gap={4} align="center" pt={40}>
                <Title order={3} size="h1">
                  {greeting(time, 'Ada')}
                </Title>
                <Text size="xs" c="dimmed">
                  {time[0]!.toUpperCase() + time.slice(1)}
                </Text>
              </Stack>
            </Box>
            <Stack gap={4} p="md" pt={0}>
              {sayings[time].map((saying) => (
                <Text key={saying} size="sm" className="glint-home-saying">
                  {saying}
                </Text>
              ))}
            </Stack>
          </Paper>
        ))}
      </SimpleGrid>
    </Section>
  );
}

/** The Context page's light, around a field and a card. */
function Glows() {
  return (
    <Section
      title="Glow"
      intro="The Context page is where people and AI apps learn the same words, so it has a light of its own: the home page’s colors, drifting slowly around the one thing to do there. It’s brighter while it’s used, and keeps still for anyone who asks for less motion. A page has one glow at most, and no other page has any."
    >
      <Paper withBorder radius="md" pos="relative" style={{ overflow: 'hidden', isolation: 'isolate' }}>
        <div className="glint-glow-page" />
        <Stack align="center" gap={56} px="xl" py={64}>
          <Glow style={{ width: '100%', maxWidth: 620 }}>
            <TextInput
              aria-label="A field that glows"
              placeholder="Search for a word"
              leftSection={<SearchIcon size={18} />}
              size="lg"
              radius="xl"
              classNames={{ input: 'glint-glow-field' }}
            />
          </Glow>
          <Glow radius="var(--mantine-radius-lg)" style={{ width: '100%', maxWidth: 620 }}>
            <Paper radius="lg" p="xl">
              <Text ta="center">Around a card, while there’s nothing to search.</Text>
            </Paper>
          </Glow>
        </Stack>
      </Paper>
    </Section>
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
              name="Split button"
              note="A filter with a value and its clear button: one piece, so it lifts as one. Each half takes its own hover color."
              render={(lift) => (
                <Button.Group data-lift={lift}>
                  <Button size="xs" variant="light" rightSection={<AccordionChevron size={12} />}>
                    <Text span size="xs" fw={600} mr={4}>
                      City:
                    </Text>
                    <Text span size="xs">
                      Riyadh
                    </Text>
                  </Button>
                  <ClearHalf tooltip="Use the chart’s own value" label="Use the chart’s own value for City" onClear={() => {}} />
                </Button.Group>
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
        title="Icon buttons"
        intro="Each lifts on hover over a soft, neutral background: its color stays in the icon. Only keyboard focus draws a ring, in the button’s own color. One that opens a menu stays lifted while the menu is open, so it’s clear which button the menu belongs to: open the ⋯ menu to see. Disabled, it looks as Mantine has it, and doesn’t lift."
      >
        <Table withRowBorders={false} verticalSpacing="sm" layout="fixed">
          <Table.Thead>
            <Table.Tr>
              <Table.Th w={190} />
              {['Enabled', 'Hovered', 'Pressed', 'Disabled', 'Try it'].map((label) => (
                <Table.Th key={label}>{label}</Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {iconSpecimens.map((specimen) => (
              <Table.Tr key={specimen.name}>
                <Table.Td>
                  <Text size="sm" fw={500}>
                    {specimen.name}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {specimen.note}
                  </Text>
                </Table.Td>
                {(['', 'lifted', 'pressed', 'disabled'] as const).map((state) => (
                  <Table.Td key={state} py="md">
                    <ActionIcon
                      variant={specimen.variant}
                      color={specimen.color}
                      size="lg"
                      aria-label={`${specimen.name}, ${state || 'enabled'}`}
                      disabled={state === 'disabled'}
                      data-lift={state === 'lifted' || state === 'pressed' ? state : undefined}
                    >
                      <specimen.Glyph />
                    </ActionIcon>
                  </Table.Td>
                ))}
                <Table.Td py="md">
                  {specimen.menu ? (
                    <Menu position="bottom-end" withinPortal={false}>
                      <Menu.Target>
                        <ActionIcon variant={specimen.variant} color={specimen.color} size="lg" aria-label="Actions">
                          <specimen.Glyph />
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item>Rename…</Menu.Item>
                        <Menu.Item>Move…</Menu.Item>
                        <Menu.Item color="red">Delete…</Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  ) : (
                    <ActionIcon
                      variant={specimen.variant}
                      color={specimen.color}
                      size="lg"
                      aria-label={`${specimen.name}, live`}
                    >
                      <specimen.Glyph />
                    </ActionIcon>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Section>

      <Section
        title="Toggles"
        intro="An icon button that’s on or off is filled in when on, and outlined when off. Hovering lifts it over the same neutral background as any icon button, and never fills it with color, so hovered can’t be mistaken for on. Disabled, it looks like any disabled icon button, and its tooltip always says why: hover over one to see."
      >
        <Table withRowBorders={false} verticalSpacing="sm" layout="fixed">
          <Table.Thead>
            <Table.Tr>
              <Table.Th w={190} />
              {['On', 'Off', 'Hovered', 'Disabled, on', 'Disabled, off', 'Try it'].map((label) => (
                <Table.Th key={label}>{label}</Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {toggleSpecimens.map((specimen) => (
              <Table.Tr key={specimen.label}>
                <Table.Td>
                  <Text size="sm" fw={500}>
                    {specimen.label}
                  </Text>
                </Table.Td>
                {[true, false].map((on) => (
                  <Table.Td key={String(on)} py="md">
                    <ActionIcon
                      variant="subtle"
                      color={specimen.color}
                      size="lg"
                      className="glint-toggle"
                      aria-label={specimen.label}
                      aria-pressed={on}
                    >
                      <specimen.Glyph />
                    </ActionIcon>
                  </Table.Td>
                ))}
                <Table.Td py="md">
                  <ActionIcon
                    variant="subtle"
                    color={specimen.color}
                    size="lg"
                    className="glint-toggle"
                    aria-label={specimen.label}
                    aria-pressed={false}
                    data-lift="lifted"
                  >
                    <specimen.Glyph />
                  </ActionIcon>
                </Table.Td>
                {[true, false].map((on) => (
                  <Table.Td key={String(on)} py="md">
                    <ToggleIconButton
                      label={specimen.label}
                      on={on}
                      onChange={() => {}}
                      color={specimen.color}
                      icon={<specimen.Glyph />}
                      disabledReason={specimen.reason}
                    />
                  </Table.Td>
                ))}
                <Table.Td py="md">
                  <LiveToggle specimen={specimen} />
                </Table.Td>
              </Table.Tr>
            ))}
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
        intro="As in Browse: a folder in the tree, or a row that opens a chart, is highlighted and lifts as one rounded piece. Its name is in the text’s color, at medium weight, since the whole row is what you click. The ⋯ on a row doesn’t lift again: only one thing lifts at a time. Open a row’s menu, and the row stays lifted until it closes. Nothing here has sharp corners, not even a highlight."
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
                    <Anchor component="button" type="button" size="sm">
                      {row.name}
                    </Anchor>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" c="dimmed">
                      {row.kind}
                    </Text>
                  </Table.Td>
                  <Table.Td w={48}>
                    <Menu position="bottom-end" withinPortal={false}>
                      <Menu.Target>
                        <ActionIcon variant="subtle" color="gray" aria-label={`Actions for ${row.name}`}>
                          <More />
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item>Rename…</Menu.Item>
                        <Menu.Item>Move…</Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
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
          <SimpleGrid cols={{ base: 2, sm: 4, md: 7 }} spacing="md">
            {(['series', 'pie', 'treemap', 'scatter', 'funnel', 'matrix', 'table'] as const).map((type) => (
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

/** Small icons drawn both filled and outlined, so disabled can drop the fill and keep the outline. */
const glyph = (paths: ReactNode) =>
  function Glyph() {
    return (
      <svg
        width={18}
        height={18}
        viewBox="0 0 24 24"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinejoin="round"
        aria-hidden
      >
        {paths}
      </svg>
    );
  };
const Play = glyph(<path d="M7 4.5v15l12-7.5z" />);
const Star = glyph(<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z" />);
const Trash = glyph(<path d="M5 7h14l-1.2 12.2a1.5 1.5 0 0 1-1.5 1.3H7.7a1.5 1.5 0 0 1-1.5-1.3zM9 4h6l1 2H8z" />);
const More = glyph(
  <>
    <circle cx="5.5" cy="12" r="1.8" />
    <circle cx="12" cy="12" r="1.8" />
    <circle cx="18.5" cy="12" r="1.8" />
  </>,
);

const Bell = glyph(<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 20.5h4" />);

const iconSpecimens = [
  {
    name: 'Primary',
    note: 'The main action, such as Run.',
    variant: 'filled',
    color: 'glint',
    Glyph: Play,
    menu: false,
  },
  { name: 'Menu', note: 'Such as the ⋯ on a row.', variant: 'subtle', color: 'gray', Glyph: More, menu: true },
  { name: 'Danger', note: 'Such as removing something.', variant: 'subtle', color: 'red', Glyph: Trash, menu: false },
] as const;

const toggleSpecimens = [
  { label: 'Favorite', color: 'yellow', Glyph: Star, reason: 'Only Editors can mark favorites.' },
  { label: 'Notify me', color: 'glint', Glyph: Bell, reason: 'Set up email in Settings to be notified.' },
] as const;

function LiveToggle({ specimen }: { specimen: (typeof toggleSpecimens)[number] }) {
  const [on, setOn] = useState(false);
  return (
    <ToggleIconButton
      label={specimen.label}
      on={on}
      onChange={setOn}
      color={specimen.color}
      icon={<specimen.Glyph />}
    />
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
