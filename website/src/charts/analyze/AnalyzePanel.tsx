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
import { resolveChart, type ChartData } from '../resolve';
import type { Analysis, Choices, Confidence } from './analysis';
import { useAnalysis } from './useAnalysis';
import { describe, describeValue, writer, type PatternWords } from './words';

interface Props {
  config: ChartConfig;
  data: ChartData;
  /** From hourNow. */
  now: string;
  choices: Choices;
  onChoicesChange: (choices: Choices) => void;
}

/** Says what a bar or line chart's values add up to: what's typical, expected, different, and changing. */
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

function SeriesPanel({ config, data, now, choices: chosen, onChoicesChange }: Props & { config: SeriesChartConfig }) {
  const series = useMemo(() => listSeries(config, data), [config, data]);
  // The chart may have changed since a series was chosen.
  const current = series.find(({ value }) => value === seriesKey(chosen.series ?? 0, chosen.group ?? null)) ?? series[0];
  const { confidence, missingDates } = chosen;
  const request = useMemo(
    () => ({
      config,
      data,
      now,
      choices: { series: current?.series, group: current?.group ?? undefined, confidence, missingDates },
    }),
    [config, data, now, current, confidence, missingDates],
  );
  const state = useAnalysis(request);
  const change = (choices: Partial<Choices>) => onChoicesChange({ ...chosen, ...choices });

  return (
    // Room for the focus rings at the edges.
    <Stack gap="lg" p={2} pr="sm">
      {series.length > 1 && (
        <Select
          label="Series"
          data={series.map(({ value, label }) => ({ value, label }))}
          value={current!.value}
          allowDeselect={false}
          searchable={series.length > 10}
          onChange={(value) => {
            const { series: index, group } = series.find((item) => item.value === value)!;
            change({ series: index, group: group ?? undefined });
          }}
        />
      )}
      {state?.status === 'loading' && <Loader size="sm" aria-label="Loading the analysis" />}
      {state?.status === 'failed' && (
        <Alert color="red" title="The analysis didn’t work">
          <Button size="xs" variant="default" onClick={state.retry}>
            Try again
          </Button>
        </Alert>
      )}
      {state?.status === 'done' && <Answers analysis={state.analysis} config={config} onChange={change} />}
    </Stack>
  );
}

interface AnswersProps {
  analysis: Analysis;
  config: SeriesChartConfig;
  onChange: (choices: Partial<Choices>) => void;
}

function Answers({ analysis, config, onChange }: AnswersProps) {
  const words = useMemo(() => describe(analysis, config), [analysis, config]);
  const { settings, limit, notes, step } = analysis;
  const missing = limit?.code === 'sparse' || notes.some(({ code }) => code === 'missingSkipped' || code === 'missingZero');
  const compared = !analysis.problem && !limit;

  return (
    <>
      <Box role="status">
        <Title order={3}>{words.answer.title}</Title>
        <Text size="sm" mt={4}>
          {words.answer.text}
        </Text>
      </Box>

      {compared && settings && (
        <ConfidenceChoice value={settings.confidence} onChange={(confidence) => onChange({ confidence })}>
          {words.confidence}
        </ConfidenceChoice>
      )}

      {words.facts.map(({ about, title, text }) => (
        <Section key={about} title={title}>
          <Text size="sm">{text}</Text>
        </Section>
      ))}

      {words.outside && (
        <Section title="Values that stand out">
          <Text size="sm">{words.outside}</Text>
          <Outside analysis={analysis} config={config} />
        </Section>
      )}

      {words.patterns.length > 0 && (
        <Section title="Patterns">
          {words.patterns.map((pattern) => (
            <PatternDetails key={pattern.title} pattern={pattern} />
          ))}
        </Section>
      )}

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

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Stack component="section" aria-label={title} gap={6}>
      <Title order={4} size="sm">
        {title}
      </Title>
      {children}
    </Stack>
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
        <Tooltip
          multiline
          w={300}
          position="bottom-start"
          events={{ hover: true, focus: true, touch: true }}
          label={
            <Stack gap={6} py={4}>
              <span>How sure Glint has to be before it calls something different.</span>
              <span>
                <strong>90%</strong> notices smaller changes, but about 1 in 10 ordinary days or weeks is called different
                by chance.
              </span>
              <span>
                <strong>95%</strong> is in between: about 1 in 20 by chance.
              </span>
              <span>
                <strong>99%</strong> is rarely wrong, about 1 in 100, but misses smaller changes.
              </span>
            </Stack>
          }
        >
          {/* Focusable, so the keyboard can reach the explanation too. */}
          <Box component="span" display="inline-flex" bdrs="xl" tabIndex={0} role="img" aria-label="What confidence means">
            <InfoIcon size={16} color="var(--mantine-color-dimmed)" />
          </Box>
        </Tooltip>
      </Group>
      <SegmentedControl
        aria-label="Confidence"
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

/** Values to list before asking for the rest. */
const few = 5;

/** Values outside their range, far ones first, then the newest. */
function Outside({ analysis, config }: { analysis: Analysis; config: SeriesChartConfig }) {
  const [all, setAll] = useState(false);
  const write = writer(analysis, config);
  const outside = analysis.values.filter(({ place }) => place === 'above' || place === 'below').reverse();
  const far = outside.filter((value) => value.far);
  const listed = all ? [...far, ...outside.filter((value) => !value.far)] : far.slice(0, few);
  return (
    <>
      {listed.map((value) => (
        <Text key={value.at} size="sm">
          {describeValue(value, write)}
        </Text>
      ))}
      {outside.length > listed.length && <More onClick={() => setAll(true)}>Show all {outside.length}</More>}
    </>
  );
}

function PatternDetails({ pattern: { title, text, more, parts } }: { pattern: PatternWords }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <Text size="sm">{text}</Text>
      {all ? <Pairs label={title} pairs={parts} /> : <More onClick={() => setAll(true)}>{more}</More>}
    </>
  );
}

function More({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button variant="subtle" size="compact-sm" ml={-8} style={{ alignSelf: 'flex-start' }} onClick={onClick}>
      {children}
    </Button>
  );
}

function Pairs({ label, pairs }: { label: string; pairs: [name: string, value: string][] }) {
  return (
    <Table aria-label={label} verticalSpacing={4} horizontalSpacing={0} fz="sm">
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

const seriesKey = (series: number, group: string | null) => JSON.stringify([series, group]);

/** The chart's series, by the names it draws them with. */
function listSeries(config: SeriesChartConfig, data: ChartData) {
  const resolved = resolveChart(config, data);
  if (!resolved.ok || resolved.value.type !== 'series') {
    return [];
  }
  const { config: drawn, series } = resolved.value;
  const listed = series.map(({ name, config: own, group }) => {
    const index = drawn.series.indexOf(own);
    return { value: seriesKey(index, group), label: name, series: index, group };
  });
  // The text "null" and NULL are the same group to the analysis.
  return listed.filter(({ value }, i) => listed.findIndex((other) => other.value === value) === i);
}
