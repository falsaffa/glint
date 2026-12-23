import { Box, Group, SimpleGrid, Stack, Table, Text, Tooltip, UnstyledButton } from '@mantine/core';
import { useMemo } from 'react';

import { ArrowDownIcon, ArrowUpIcon, CheckIcon } from '../components/icons';
import { verdictOf, writeRate, type Verdict } from './abTestWords';
import { useChartTheme } from './ChartColorsProvider';
import { parseColor, readableText } from './colors';
import { compileGroupFunnel, compileSteps } from './compile';
import { LazyEChart } from './LazyEChart';
import type { AbTestGroup, ResolvedAbTest } from './resolve';
import { ChartTitle } from './TableChart';
import { abTestColors, type ChartTheme } from './theme';
import { useSize } from './useSize';

/** The height of each step in a funnel, in pixels. */
const stepHeight = 40;
/** Bars any lower than this say little, so a small box has only the rates and results. */
const leastBars = 90;
/** What's around a funnel: its group's name, rate, and result. */
const aroundFunnel = 130;

/**
 * Draws an A/B test: the bars with ECharts, and each group's rate and result as
 * real text below them, which also says which color is which. In a small box,
 * such as on a dashboard, only the text is left.
 */
export function AbTestChart({ chart }: { chart: ResolvedAbTest }) {
  const theme = useChartTheme();
  const { config, groups } = chart;
  const layout = config.layout ?? 'steps';
  const colors = abTestColors(chart, theme);
  const title = config.title ? `${config.title.text}. ` : '';
  const { ref, height } = useSize();
  const funnels = layout === 'funnels' && (height === 0 || height >= chart.steps.length * stepHeight + aroundFunnel);
  return (
    <Stack
      component="figure"
      ref={ref}
      // Room for the outline of a result that has the keyboard's focus, which scrolling would cut off.
      m={-4}
      p={4}
      gap="sm"
      h="calc(100% + 8px)"
      aria-label={`${title}An A/B test of ${groups.length} groups.`}
      style={{ overflow: 'auto' }}
    >
      <ChartTitle title={config.title} />
      {layout === 'steps' && <Steps chart={chart} theme={theme} />}
      <SimpleGrid minColWidth={funnels ? 170 : 150} autoFlow="auto-fit" spacing="md" style={{ flexShrink: 0 }}>
        {groups.map((group, i) => (
          <Stack key={i} gap={4} miw={0}>
            <GroupName group={group} color={colors[i]!} isControl={i === 0} />
            {funnels && <GroupFunnel chart={chart} index={i} theme={theme} />}
            <Rate chart={chart} group={group} />
            <Result chart={chart} group={group} theme={theme} />
          </Stack>
        ))}
      </SimpleGrid>
    </Stack>
  );
}

/** An element's width in steps of 10 pixels, so that resizing it doesn't draw it again each time. */
function useRoughWidth() {
  const { ref, width, height } = useSize();
  return { ref, width: Math.floor(width / 10) * 10, height };
}

function Steps({ chart, theme }: { chart: ResolvedAbTest; theme: ChartTheme }) {
  // It takes the height that the text leaves, whether or not that's enough to draw in.
  const { ref, width, height } = useRoughWidth();
  const fits = width > 0 && height >= leastBars;
  const option = useMemo(() => (fits ? compileSteps(chart, theme, width) : null), [chart, theme, width, fits]);
  return (
    // Without bars, the space goes below the text.
    <Box flex={1} mih={0} pos="relative" style={{ order: fits ? undefined : 1 }}>
      <Box pos="absolute" inset={0} ref={ref}>
        {option && (
          <LazyEChart option={option} label={`Bars of how many in each group reached each step: ${chart.steps.slice(1).join(', ')}.`} />
        )}
      </Box>
    </Box>
  );
}

function GroupName({ group, color, isControl }: { group: AbTestGroup; color: string; isControl: boolean }) {
  return (
    <Group gap={8} wrap="nowrap">
      <Box w={10} h={10} bg={color} style={{ borderRadius: 2, flexShrink: 0 }} aria-hidden />
      <Text size="sm" fw={500} truncate title={group.name}>
        {group.name}
      </Text>
      {isControl && !/^control$/i.test(group.name) && (
        <Text size="xs" c="dimmed">
          Control
        </Text>
      )}
    </Group>
  );
}

function GroupFunnel({ chart, index, theme }: { chart: ResolvedAbTest; index: number; theme: ChartTheme }) {
  const { ref, width } = useRoughWidth();
  const option = useMemo(
    () => (width > 0 ? compileGroupFunnel(chart, index, theme, width) : null),
    [chart, index, theme, width],
  );
  const { name, counts } = chart.groups[index]!;
  const reached = chart.steps.map((step, i) => `${step} ${counts[i]!.toLocaleString()}`).join(', ');
  return (
    <Box h={chart.steps.length * stepHeight} ref={ref}>
      {option && <LazyEChart option={option} label={`A funnel of ${name}: ${reached}.`} />}
    </Box>
  );
}

function Rate({ chart: { goal, decimals }, group }: { chart: ResolvedAbTest; group: AbTestGroup }) {
  const rate = group.shares[goal] ?? null;
  return (
    <Text fz={26} fw={650} lh={1.2} style={{ fontVariantNumeric: 'tabular-nums' }}>
      {rate === null ? '–' : writeRate(rate, decimals)}
    </Text>
  );
}

function Result({ chart, group, theme }: { chart: ResolvedAbTest; group: AbTestGroup; theme: ChartTheme }) {
  const verdict = verdictOf(chart, group);
  if (!verdict) {
    return null;
  }
  return (
    <Tooltip
      label={<Details verdict={verdict} />}
      multiline
      maw={340}
      p="sm"
      position="bottom-start"
      events={{ hover: true, focus: true, touch: true }}
      disabled={chart.config.tooltip?.show === false}
      bg={theme.surface}
      c={theme.text}
      bd={`1px solid ${theme.axisLine}`}
    >
      {/* A button, so that the keyboard reaches its details. */}
      <UnstyledButton w="fit-content" maw="100%" style={{ cursor: 'default' }}>
        <Group gap={6} wrap="nowrap" align="flex-start">
          <Mark verdict={verdict} theme={theme} />
          <div>
            <Text fz={13} fw={verdict.tone === 'none' ? 400 : 600} lh="20px">
              {verdict.line}
            </Text>
            {verdict.users && (
              <Text size="xs" c="dimmed">
                {verdict.users}
              </Text>
            )}
          </div>
        </Group>
      </UnstyledButton>
    </Tooltip>
  );
}

const meanings = { good: 'Better', bad: 'Worse', none: 'Not certain' };

/** A check, an arrow, or a dash, so the result reads without its color. */
function Mark({ verdict: { tone, direction }, theme }: { verdict: Verdict; theme: ChartTheme }) {
  const color = { good: theme.positive, bad: theme.negative, none: theme.gridLine }[tone];
  const parsed = parseColor(color);
  return (
    <Box
      role="img"
      aria-label={meanings[tone]}
      w={20}
      h={20}
      bg={color}
      c={tone === 'none' || !parsed ? theme.mutedText : readableText(parsed)}
      style={{ borderRadius: '50%', display: 'grid', placeItems: 'center', flexShrink: 0 }}
    >
      {tone === 'good' ? (
        <CheckIcon size={13} />
      ) : tone === 'none' ? (
        <Box w={8} h={2} bg="currentColor" />
      ) : direction === 'up' ? (
        <ArrowUpIcon size={13} />
      ) : (
        <ArrowDownIcon size={13} />
      )}
    </Box>
  );
}

function Details({ verdict: { details, note } }: { verdict: Verdict }) {
  return (
    <Stack gap={8}>
      <Table withRowBorders={false} verticalSpacing={2} horizontalSpacing={0} fz={13}>
        <Table.Tbody>
          {details.map(([name, value]) => (
            <Table.Tr key={name}>
              <Table.Th fw={400} c="dimmed" pr="md" ta="left" style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                {name}
              </Table.Th>
              <Table.Td fw={500}>{value}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <Text size="xs" c="dimmed">
        {note}
      </Text>
    </Stack>
  );
}
