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
import { useId, useMemo, type ReactNode } from 'react';

import { InfoIcon } from '../../components/icons';
import type { ChartConfig, SeriesChartConfig } from '../config';
import { PercentilesInput } from '../PercentilesInput';
import type { ChartData } from '../resolve';
import { drawsAnything, lineNames, type Analysis, type AnalyzeSettings, type Confidence, type LineName } from './analysis';
import { chosenSeries, listSeries, makeRequest } from './request';
import { useAnalysis } from './useAnalysis';
import { describe, describeProblem, stackedReason } from './words';

interface Props {
  config: ChartConfig;
  data: ChartData;
  settings: AnalyzeSettings;
  onChange: (settings: AnalyzeSettings) => void;
  /** Whether the lines are kept on the chart. Null for someone who can't change it. */
  keep: { on: boolean; onChange: (on: boolean, settings: AnalyzeSettings) => void } | null;
}

/**
 * Shows the numbers behind a chart, and chooses which of them it draws. What
 * they mean is for whoever reads them to say.
 */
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

function SeriesPanel({ config, data, settings, onChange, keep }: Props & { config: SeriesChartConfig }) {
  const series = useMemo(() => listSeries(config, data), [config, data]);
  const current = chosenSeries(series, settings);
  const request = useMemo(() => makeRequest(config, data, settings), [config, data, settings]);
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
        <Numbers
          analysis={state.analysis}
          config={config}
          settings={settings}
          onChange={change}
          keep={keep && { on: keep.on, onChange: (on) => keep.onChange(on, whole) }}
        />
      )}
    </Stack>
  );
}

interface NumbersProps {
  analysis: Analysis;
  config: SeriesChartConfig;
  settings: AnalyzeSettings;
  onChange: (settings: Partial<AnalyzeSettings>) => void;
  keep: { on: boolean; onChange: (on: boolean) => void } | null;
}

function Numbers({ analysis, config, settings, onChange, keep }: NumbersProps) {
  const words = useMemo(() => describe(analysis, config), [analysis, config]);
  const used = analysis.settings;
  const stacked = used !== null && config.series[used.series]?.stack !== undefined;
  /** A switch for a line, unless it can't be drawn. */
  const lineSwitch = (name: LineName, drawable = true): Toggle | null =>
    stacked || !drawable
      ? null
      : {
          on: settings.show.includes(name),
          // In the same order, however they're turned on.
          onChange: (on) => onChange({ show: lineNames.filter((other) => (other === name ? on : settings.show.includes(other))) }),
        };

  return (
    <>
      {analysis.problem && <Text size="sm">{describeProblem(analysis.problem)}</Text>}
      {words && used && (
        <>
          <Section title="Lines">
            {stacked && (
              <Text size="sm" c="dimmed">
                {stackedReason}
              </Text>
            )}
            <LineRow name="Average" value={words.average} toggle={lineSwitch('average')} />
            <LineRow name="Median" value={words.median} toggle={lineSwitch('median')} />
            <PercentilesInput
              label="Percentiles"
              description="Such as 90, for the value that 90% are at or below."
              data-path="analysis.percentiles.*"
              value={used.percentiles}
              onChange={(percentiles) => onChange({ percentiles })}
            />
            {words.percentiles.length > 0 && (
              <Group gap="xs" role="list" aria-label="Values at the percentiles">
                {words.percentiles.map((text) => (
                  <Text key={text} size="sm" role="listitem">
                    {text}
                  </Text>
                ))}
              </Group>
            )}
          </Section>

          <Section title="Trend line" info={<AboutRSquared />} toggle={lineSwitch('trend', analysis.trend !== null)}>
            {words.trend.rows.length > 0 && <Pairs label="Trend line" pairs={words.trend.rows} />}
            {words.trend.text.map((text) => (
              <Text key={text} size="sm" c="dimmed">
                {text}
              </Text>
            ))}
          </Section>

          <Section title="Range" info={<AboutRange />} toggle={lineSwitch('range', analysis.range !== null)}>
            {words.range.rows.length > 0 && (
              <>
                <Group justify="space-between" wrap="nowrap">
                  <Text size="sm" c="dimmed">
                    Holds about
                  </Text>
                  <SegmentedControl
                    aria-label="Holds about"
                    data-path="analysis.confidence"
                    size="xs"
                    data={levels.map((level) => ({ value: String(level), label: `${level}%` }))}
                    value={String(used.confidence)}
                    onChange={(level) => onChange({ confidence: Number(level) as Confidence })}
                  />
                </Group>
                <Pairs label="Range" pairs={words.range.rows} />
              </>
            )}
            {words.range.text.map((text) => (
              <Text key={text} size="sm" c="dimmed">
                {text}
              </Text>
            ))}
            {analysis.range && <LineRow name="Circle values outside it" toggle={lineSwitch('outside')} />}
          </Section>

          <Section title="Summary">
            <Pairs label="Summary" pairs={words.summary} />
            {words.notes.length > 0 && (
              <List size="sm" c="dimmed" spacing={4} pr="xs">
                {words.notes.map((note) => (
                  <List.Item key={note}>{note}</List.Item>
                ))}
              </List>
            )}
            <Switch
              size="sm"
              data-path="analysis.leaveOutLast"
              label="Leave out the last value"
              description="Such as today, while it isn’t over."
              checked={used.leaveOutLast}
              onChange={(event) => onChange({ leaveOutLast: event.currentTarget.checked })}
            />
          </Section>
        </>
      )}

      {/* Lines that a chart already keeps can always be taken off it. */}
      {keep && (keep.on || (words && !stacked)) && (
        <Switch
          size="sm"
          label="Keep on the chart"
          description={
            keep.on || drawsAnything(settings)
              ? 'Shows these lines wherever the chart is, dashboards included.'
              : 'Turn on a line first, to show it wherever the chart is.'
          }
          disabled={!keep.on && !drawsAnything(settings)}
          checked={keep.on}
          onChange={(event) => keep.onChange(event.currentTarget.checked)}
        />
      )}
    </>
  );
}

interface Toggle {
  on: boolean;
  onChange: (on: boolean) => void;
}

interface SectionProps {
  title: string;
  /** An explanation, beside the title. */
  info?: ReactNode;
  /** Draws what the section is about on the chart. Null if it can't be. */
  toggle?: Toggle | null;
  children: ReactNode;
}

function Section({ title, info, toggle, children }: SectionProps) {
  return (
    <Stack component="section" aria-label={title} gap={6}>
      <Group gap={6} wrap="nowrap">
        <Title order={4} size="sm">
          {title}
        </Title>
        {info}
        {toggle && <LineSwitch {...toggle} aria-label={title} ml="auto" />}
      </Group>
      {children}
    </Stack>
  );
}

function LineSwitch({ on, onChange, ...rest }: Toggle & { id?: string; 'aria-label'?: string; ml?: 'auto' }) {
  return (
    <Switch
      {...rest}
      size="sm"
      data-path="analysis.show.*"
      checked={on}
      onChange={(event) => onChange(event.currentTarget.checked)}
    />
  );
}

/** A line's name and value, with a switch that draws it. */
function LineRow({ name, value, toggle }: { name: string; value?: string; toggle: Toggle | null }) {
  const id = useId();
  return (
    <Group gap="sm" wrap="nowrap">
      <Text size="sm" c="dimmed" flex={1} {...(toggle && { component: 'label', htmlFor: id })}>
        {name}
      </Text>
      {value !== undefined && <Text size="sm">{value}</Text>}
      {toggle && <LineSwitch {...toggle} id={id} />}
    </Group>
  );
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

function AboutRSquared() {
  return (
    <Info label="What R² means">
      <span>
        The trend line is the straight line that comes closest to all the values. R² says how closely they follow it, from 0 to 1.
      </span>
      <span>
        <strong>Close to 1:</strong> values are close to the line, so it describes them well.
      </span>
      <span>
        <strong>Close to 0:</strong> values are far from the line compared with how much it rises or falls, so it says little about them.
      </span>
      <span>
        Values that hardly change also have a low R², since there’s no slope to follow. The width of the range says how close they stay.
      </span>
    </Info>
  );
}

function AboutRange() {
  return (
    <Info label="What the range means">
      <span>A band around the trend line, wide enough that about 95% of values like these fall inside, or 90% or 99%.</span>
      <span>
        <strong>Width</strong> says how precise it is. ±5% of the average says a lot about a value, and ±60% says little. With few values it’s
        wider, since there’s less to go on.
      </span>
      <span>
        <strong>Values inside</strong> says whether it holds what it should. Well under 95% means that a few values are far from the rest.
      </span>
    </Info>
  );
}

const levels: Confidence[] = [90, 95, 99];

function Pairs({ label, pairs }: { label: string; pairs: [name: string, value: string][] }) {
  return (
    <Table aria-label={label} verticalSpacing={4} horizontalSpacing={0} fz="sm">
      <Table.Tbody>
        {pairs.map(([name, value]) => (
          <Table.Tr key={name}>
            <Table.Th scope="row" fw={400} c="dimmed" w={130}>
              {name}
            </Table.Th>
            <Table.Td>{value}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}
