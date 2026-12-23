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
  UnstyledButton,
} from '@mantine/core';
import { useMemo, useState, type ReactNode } from 'react';

import { InfoIcon } from '../../components/icons';
import type { ChartConfig, SeriesChartConfig } from '../config';
import type { ChartData } from '../resolve';
import { lineNames, type Analysis, type AnalyzeSettings, type Confidence, type LineName, type Span } from './analysis';
import { chosenSeries, listSeries, makeRequest } from './request';
import { hourNow } from './clock';
import { useAnalysis } from './useAnalysis';
import { describe, describeValue, stackedReason, writer, type Fact, type PatternWords, type PeriodWords } from './words';

interface Props {
  config: ChartConfig;
  data: ChartData;
  /** The time zone of the chart's database, if it's known. */
  timeZone?: string;
  settings: AnalyzeSettings;
  onChange: (settings: AnalyzeSettings) => void;
  /** The dates marked on the chart. They're never saved. */
  marked: Span | null;
  onMark: (span: Span | null) => void;
  /** Whether the lines are kept on the chart. Null for someone who can't change it. */
  keep: { on: boolean; onChange: (on: boolean, settings: AnalyzeSettings) => void } | null;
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

function SeriesPanel({ config, data, timeZone, settings, onChange, marked, onMark, keep }: Props & { config: SeriesChartConfig }) {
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
          marks={{ marked, onMark }}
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
  marks: Marks;
  keep: { on: boolean; onChange: (on: boolean) => void } | null;
}

type Marks = Pick<Props, 'marked' | 'onMark'>;

function Answers({ analysis, config, show, onChange, marks, keep }: AnswersProps) {
  const words = useMemo(() => describe(analysis, config), [analysis, config]);
  const { settings, limit, notes, step } = analysis;
  const missing =
    settings?.missingDates === 'zero' || limit?.code === 'sparse' || notes.some(({ code }) => code === 'missingSkipped' || code === 'missingZero');
  const compared = !analysis.problem && !limit;
  const stacked = settings !== null && config.series[settings.series]?.stack !== undefined;

  return (
    <>
      <Box role="status">
        <Title order={3}>{words.answer.title}</Title>
        <Text size="sm" mt={4}>
          {words.answer.text}
        </Text>
        <MarkButton fact={words.answer} marks={marks} />
      </Box>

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

      {words.facts.map((fact) => (
        <Section key={fact.about} title={fact.title}>
          <Text size="sm">{fact.text}</Text>
          <MarkButton fact={fact} marks={marks} />
        </Section>
      ))}

      {words.outside && (
        <Section title="Values that stand out">
          <Text size="sm">{words.outside}</Text>
          <Outside analysis={analysis} config={config} marks={marks} />
        </Section>
      )}

      {(words.weeks.length > 0 || words.months.length > 0) && (
        <Periods weeks={words.weeks} months={words.months} marks={marks} />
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

/** Values to list before asking for the rest. */
const few = 5;

/** Values outside their range, far ones first, then the newest. */
function Outside({ analysis, config, marks }: Pick<AnswersProps, 'analysis' | 'config' | 'marks'>) {
  const [all, setAll] = useState(false);
  const write = writer(analysis, config);
  const outside = analysis.values.filter(({ place }) => place === 'above' || place === 'below').reverse();
  const far = outside.filter((value) => value.far);
  const listed = all ? [...far, ...outside.filter((value) => !value.far)] : far.slice(0, few);
  return (
    <>
      {listed.map((value) => (
        <Markable key={value.at} span={{ from: value.at, to: value.at }} marks={marks}>
          <Text size="sm">{describeValue(value, write)}</Text>
        </Markable>
      ))}
      {outside.length > listed.length && <More onClick={() => setAll(true)}>Show all {outside.length}</More>}
    </>
  );
}

/** The latest weeks or months, each beside what was expected of it. */
function Periods({ weeks, months, marks }: { weeks: PeriodWords[]; months: PeriodWords[]; marks: Marks }) {
  const [kind, setKind] = useState<'weeks' | 'months'>('weeks');
  const [all, setAll] = useState(false);
  const both = weeks.length > 0 && months.length > 0;
  const shown = both ? { weeks, months }[kind] : [...weeks, ...months];
  const listed = all ? shown : shown.slice(0, few);
  const names = both ? 'Weeks and months' : weeks.length > 0 ? 'Weeks' : 'Months';
  return (
    <Section title={names}>
      {both && (
        <SegmentedControl
          aria-label="Compare by"
          size="xs"
          data={[
            { value: 'weeks', label: 'Weeks' },
            { value: 'months', label: 'Months' },
          ]}
          value={kind}
          onChange={(next) => setKind(next as typeof kind)}
        />
      )}
      <Text size="sm" c="dimmed">
        Choose one to mark it on the chart.
      </Text>
      {listed.map((period) => (
        <Markable key={period.name} span={period.span} marks={marks}>
          <Group justify="space-between" gap="xs">
            <Text size="sm" fw={500}>
              {period.name}
            </Text>
            <Text size="sm" fw={period.different ? 600 : 400} c={period.different ? undefined : 'dimmed'}>
              {period.place}
            </Text>
          </Group>
          <Text size="sm" c="dimmed">
            {period.text}
          </Text>
        </Markable>
      ))}
      {shown.length > listed.length && <More onClick={() => setAll(true)}>Show all {shown.length}</More>}
    </Section>
  );
}

const sameSpan = (a: Span | null, b: Span) => a?.from === b.from && a.to === b.to;

/** Something that's marked on the chart when chosen, and unmarked when chosen again. */
function Markable({ span, marks: { marked, onMark }, children }: { span: Span; marks: Marks; children: ReactNode }) {
  const on = sameSpan(marked, span);
  return (
    <UnstyledButton
      className="glint-lift"
      aria-pressed={on}
      onClick={() => onMark(on ? null : span)}
      px="xs"
      py={6}
      mx={-2}
      bdrs="sm"
      bg={on ? 'var(--mantine-primary-color-light)' : undefined}
    >
      {children}
    </UnstyledButton>
  );
}

function MarkButton({ fact: { span }, marks: { marked, onMark } }: { fact: Fact; marks: Marks }) {
  if (!span) {
    return null;
  }
  const on = sameSpan(marked, span);
  return <More onClick={() => onMark(on ? null : span)}>{on ? 'Remove the mark' : 'Mark on the chart'}</More>;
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
