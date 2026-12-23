import {
  Alert,
  Box,
  Button,
  Group,
  List,
  Loader,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { useMemo, useState, type ReactNode } from 'react';

import { InfoIcon } from '../../components/icons';
import type { ChartConfig, SeriesChartConfig } from '../config';
import type { ChartData } from '../resolve';
import { lineNames, type Analysis, type AnalyzeSettings, type Confidence, type LineName } from './analysis';
import { chosenSeries, listSeries, makeRequest } from './request';
import { hourNow } from './clock';
import { useAnalysis } from './useAnalysis';
import { describe, stackedReason, type PatternWords } from './words';

interface Props {
  config: ChartConfig;
  data: ChartData;
  /** The time zone of the chart's database, if it's known. */
  timeZone?: string;
  settings: AnalyzeSettings;
  onChange: (settings: AnalyzeSettings) => void;
  /** Whether the lines are kept on the chart. Null for someone who can't change it. */
  keep: { on: boolean; onChange: (on: boolean, settings: AnalyzeSettings) => void } | null;
}

/** Chooses what the chart shows of its analysis, and says what the chart can't: patterns, trends, and what's typical. */
export function AnalyzePanel(props: Props) {
  const { config } = props;
  return (
    <ScrollArea h="100%" type="scroll">
      {config.type === 'series' ? (
        <SeriesPanel {...props} config={config} />
      ) : (
        <Text size="sm" c="dimmed">
          Analyze works with bar and line charts. Choose one under Visualization to use it.
        </Text>
      )}
    </ScrollArea>
  );
}

function SeriesPanel({ config, data, timeZone, settings, onChange, keep }: Props & { config: SeriesChartConfig }) {
  const now = hourNow(timeZone);
  const series = useMemo(() => listSeries(config, data), [config, data]);
  const current = chosenSeries(series, settings);
  const request = useMemo(() => makeRequest(config, data, now, settings), [config, data, now, settings]);
  const state = useAnalysis(request);
  // Which series it's about goes with every change, so that it's kept with the rest.
  const whole = { ...settings, series: current?.series ?? 0, group: current?.group ?? undefined };
  const change = (some: Partial<AnalyzeSettings>) => onChange({ ...whole, ...some });

  return (
    // Room for the focus rings at the edges.
    <Stack gap="lg" p={2} pr="sm">
      {series.length > 1 && (
        <Box data-path="analysis.group">
          <Select
            label="Series"
            data-path="analysis.series"
            data={series.map(({ value, label }) => ({ value, label }))}
            value={current!.value}
            allowDeselect={false}
            searchable={series.length > 10}
            onChange={(value) => {
              const { series: index, group } = series.find((item) => item.value === value)!;
              change({ series: index, group: group ?? undefined });
            }}
          />
        </Box>
      )}
      {state?.status === 'loading' && <Loader size="sm" aria-label="Loading the analysis" />}
      {state?.status === 'failed' && (
        <Alert color="red" title="The analysis didn’t work">
          <Button size="xs" variant="default" onClick={state.retry}>
            Try again
          </Button>
        </Alert>
      )}
      {state?.status === 'done' && (
        <Answers
          analysis={state.analysis}
          config={config}
          show={settings.show}
          onChange={change}
          keep={keep && { on: keep.on, onChange: (on) => keep.onChange(on, whole) }}
        />
      )}
    </Stack>
  );
}

interface AnswersProps {
  analysis: Analysis;
  config: SeriesChartConfig;
  show: LineName[];
  onChange: (settings: Partial<AnalyzeSettings>) => void;
  keep: { on: boolean; onChange: (on: boolean) => void } | null;
}

function Answers({ analysis, config, show, onChange, keep }: AnswersProps) {
  const words = useMemo(() => describe(analysis, config), [analysis, config]);
  const { settings, limit, notes, step } = analysis;
  const missing =
    settings?.missingDates === 'zero' || limit?.code === 'sparse' || notes.some(({ code }) => code === 'missingSkipped' || code === 'missingZero');
  const compared = !analysis.problem && !limit;
  const stacked = settings !== null && config.series[settings.series]?.stack !== undefined;

  return (
    <>
      {words.limit && (
        <Section title={words.limit.title}>
          <Text size="sm">{words.limit.text}</Text>
        </Section>
      )}

      {compared && settings && (
        <ConfidenceChoice value={settings.confidence} onChange={(confidence) => onChange({ confidence })}>
          {words.confidence}
        </ConfidenceChoice>
      )}

      {/* Lines that a chart already keeps can always be taken off it. */}
      {(analysis.summary || keep?.on) && (
        <Section title="On the chart">
          {stacked && (
            <Text size="sm" c="dimmed">
              {stackedReason}
            </Text>
          )}
          {analysis.summary && !stacked && (
            <Lines names={compared ? lineNames : ['average', 'median']} show={show} onChange={onChange} />
          )}
          {keep && (keep.on || !stacked) && (
            <Switch
              mt="xs"
              size="sm"
              label="Keep on the chart"
              description="Shows these lines wherever the chart is, dashboards included."
              checked={keep.on}
              onChange={(event) => keep.onChange(event.currentTarget.checked)}
            />
          )}
        </Section>
      )}

      {words.moves.map(({ title, text }) => (
        <Section key={title} title={title}>
          <Text size="sm">{text}</Text>
        </Section>
      ))}

      {words.patterns.length > 0 && <Patterns patterns={words.patterns} />}

      {words.summary.length > 0 && (
        <Section title="Summary">
          <Pairs label="Summary" pairs={words.summary} />
          {words.pulled && <Text size="sm">{words.pulled}</Text>}
        </Section>
      )}

      {(words.notes.length > 0 || missing) && (
        <Section title="What’s counted">
          {words.notes.length > 0 && (
            <List size="sm" c="dimmed" spacing={4} pr="xs">
              {words.notes.map((note) => (
                <List.Item key={note}>{note}</List.Item>
              ))}
            </List>
          )}
          {missing && (
            <Switch
              size="sm"
              data-path="analysis.missingDates"
              label={`Count ${step === 'hour' ? 'hours' : step ? `${step}s` : 'dates'} without a row as 0`}
              checked={settings?.missingDates === 'zero'}
              onChange={(event) => onChange({ missingDates: event.currentTarget.checked ? 'zero' : 'skip' })}
            />
          )}
        </Section>
      )}
    </>
  );
}

interface SectionProps {
  title: string;
  /** An explanation, beside the title. */
  info?: ReactNode;
  children: ReactNode;
}

function Section({ title, info, children }: SectionProps) {
  return (
    <Stack component="section" aria-label={title} gap={6}>
      <Group gap={6}>
        <Title order={4} size="sm">
          {title}
        </Title>
        {info}
      </Group>
      {children}
    </Stack>
  );
}

const lineLabels: Record<LineName, string> = {
  range: 'Expected range',
  outside: 'Values outside it',
  trend: 'Trend',
  average: 'Average',
  median: 'Median',
};

function Lines({ names, show, onChange }: Pick<AnswersProps, 'show' | 'onChange'> & { names: readonly LineName[] }) {
  return names.map((name) => (
    <Switch
      key={name}
      size="sm"
      data-path="analysis.show.*"
      label={lineLabels[name]}
      checked={show.includes(name)}
      onChange={(event) => {
        const on = event.currentTarget.checked;
        // In the same order, however they're turned on.
        onChange({ show: lineNames.filter((other) => (other === name ? on : show.includes(other))) });
      }}
    />
  ));
}

/** An i in a circle that explains what's beside it. */
function Info({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip
      multiline
      w={300}
      position="bottom-start"
      events={{ hover: true, focus: true, touch: true }}
      label={
        <Stack gap={6} py={4}>
          {children}
        </Stack>
      }
    >
      {/* Focusable, so the keyboard can reach the explanation too. */}
      <Box component="span" display="inline-flex" bdrs="xl" tabIndex={0} role="img" aria-label={label}>
        <InfoIcon size={16} color="var(--mantine-color-dimmed)" />
      </Box>
    </Tooltip>
  );
}

const levels: Confidence[] = [90, 95, 99];

interface ConfidenceProps {
  value: Confidence;
  onChange: (value: Confidence) => void;
  /** What it means for this chart. */
  children: ReactNode;
}

function ConfidenceChoice({ value, onChange, children }: ConfidenceProps) {
  return (
    <Stack gap={6}>
      <Group gap={6}>
        <Text size="sm" fw={600}>
          Confidence
        </Text>
        <Info label="What confidence means">
          <span>How sure Glint has to be before it circles a value, or says that there’s a trend.</span>
          <span>
            <strong>90%</strong> notices smaller changes, but circles about 1 in 10 ordinary values by chance.
          </span>
          <span>
            <strong>95%</strong> is in between: about 1 in 20 by chance.
          </span>
          <span>
            <strong>99%</strong> is rarely wrong, about 1 in 100, but misses smaller changes.
          </span>
        </Info>
      </Group>
      <SegmentedControl
        aria-label="Confidence"
        data-path="analysis.confidence"
        fullWidth
        size="xs"
        data={levels.map((level) => ({ value: String(level), label: `${level}%` }))}
        value={String(value)}
        onChange={(level) => onChange(Number(level) as Confidence)}
      />
      {children && (
        <Text size="sm" c="dimmed">
          {children}
        </Text>
      )}
    </Stack>
  );
}

/** How one way to divide dates compares, such as the days of the week. */
function Patterns({ patterns }: { patterns: PatternWords[] }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const there = patterns.filter(({ missing }) => missing === null);
  const { kind, title, part, parts, about, doubt } = there.find((pattern) => pattern.kind === chosen) ?? there[0]!;
  return (
    <Section
      title="Patterns"
      info={
        <Info label="How patterns are compared">
          {about.map((sentence) => (
            <span key={sentence}>{sentence}</span>
          ))}
        </Info>
      }
    >
      <Select
        aria-label="Compare by"
        size="sm"
        data={patterns.map((pattern) => ({
          value: pattern.kind,
          label: pattern.missing ? `${pattern.title} (${pattern.missing})` : pattern.title,
          disabled: pattern.missing !== null,
        }))}
        value={kind}
        allowDeselect={false}
        onChange={setChosen}
      />
      <Pairs label={title} head={[part, 'Compared with average']} pairs={parts} />
      {doubt && (
        <Text size="sm" c="dimmed">
          {doubt}
        </Text>
      )}
    </Section>
  );
}

interface PairsProps {
  label: string;
  /** What the columns hold, where it isn't plain. */
  head?: [name: string, value: string];
  pairs: [name: string, value: string][];
}

function Pairs({ label, head, pairs }: PairsProps) {
  return (
    <Table aria-label={label} verticalSpacing={4} horizontalSpacing={0} fz="sm">
      {head && (
        <Table.Thead>
          <Table.Tr>
            {head.map((name) => (
              <Table.Th key={name} fw={600}>
                {name}
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
      )}
      <Table.Tbody>
        {pairs.map(([name, value]) => (
          <Table.Tr key={name}>
            <Table.Th fw={400} c="dimmed" w={110}>
              {name}
            </Table.Th>
            <Table.Td>{value}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}
