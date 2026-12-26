import {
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
import { useId, useMemo, useState, type ReactNode } from 'react';

import { Callout } from '../../components/Callout';
import { InfoIcon } from '../../components/icons';
import { useChartTheme } from '../ChartColorsProvider';
import { mostAnalyzed, type ChartConfig, type SeriesChartConfig } from '../config';
import { PercentilesInput } from '../PercentilesInput';
import type { ChartData } from '../resolve';
import {
  allSeries,
  drawsAnything,
  eachSeries,
  lineNames,
  type Analysis,
  type AnalyzeSettings,
  type Confidence,
  type LineName,
  type SeriesLines,
  type StyledLine,
} from './analysis';
import { LineStyleButton } from './LineStyleButton';
import { chosenSeries, linesFor, listSeries, makeRequest, optionColor, settle, withLines } from './request';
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
  const theme = useChartTheme();
  const series = useMemo(() => listSeries(config, data), [config, data]);
  const each = useMemo(() => settle(eachSeries(settings), series), [settings, series]);
  // Which series the numbers are about is only for looking, so it's not among the settings.
  const [picked, setPicked] = useState<string | null>(null);
  const current = series.find(({ value }) => value === picked) ?? chosenSeries(series, each[0]!);
  const lines = useMemo(() => (current ? linesFor(each, current) : each[0]!), [current, each]);
  const { leaveOutLast } = settings;
  const request = useMemo(() => makeRequest(config, data, { ...lines, leaveOutLast }), [config, data, lines, leaveOutLast]);
  const state = useAnalysis(request);

  // Names of series go with every change, so that they're kept with the rest.
  const whole = allSeries(each, leaveOutLast);
  const change = (some: Partial<SeriesLines>) =>
    onChange(allSeries(current ? withLines(each, current, { ...lines, ...some }) : [{ ...lines, ...some }], leaveOutLast));
  const isStacked = (index: number) => config.series[index]?.stack !== undefined;
  const drawn = each.some(drawsAnything);
  const others = series.filter((option) => option !== current && !isStacked(option.series) && drawsAnything(linesFor(each, option)));
  const works = state.status !== 'done' || state.analysis.problem === null;

  return (
    // Room for the focus rings at the edges.
    <Stack gap="lg" p={2} pr="sm">
      <Stack gap="sm">
        {/* Lines that a chart already keeps can always be taken off it. */}
        {keep && (keep.on || (works && series.some((option) => !isStacked(option.series)))) && (
          <Switch
            size="sm"
            label="Keep on the chart"
            description={
              keep.on || drawn
                ? 'Shows these lines wherever the chart is, dashboards included.'
                : 'Turn on a line first, to show it wherever the chart is.'
            }
            disabled={!keep.on && !drawn}
            checked={keep.on}
            onChange={(event) => keep.onChange(event.currentTarget.checked, whole)}
          />
        )}
        <Switch
          size="sm"
          data-path="analysis.leaveOutLast"
          label="Leave out the last value"
          description={series.length > 1 ? 'Of every series. Such as today, while it isn’t over.' : 'Such as today, while it isn’t over.'}
          checked={leaveOutLast ?? false}
          onChange={(event) => onChange(allSeries(each, event.currentTarget.checked))}
        />
      </Stack>
      {series.length > 1 && (
        <Box data-path="analysis.group">
          <Select
            label="Series"
            description={
              others.length > 0
                ? `There are also lines on ${new Intl.ListFormat('en').format(others.map(({ label }) => label))}.`
                : 'Each can have lines of its own.'
            }
            data-path="analysis.series"
            data={series.map(({ value, label }) => ({ value, label }))}
            value={current!.value}
            allowDeselect={false}
            searchable={series.length > 10}
            onChange={setPicked}
          />
        </Box>
      )}
      {state.status === 'loading' && <Loader size="sm" aria-label="Loading the analysis" />}
      {state.status === 'failed' && (
        <Callout kind="error" title="The analysis didn’t work">
          <Button size="xs" variant="default" onClick={state.retry}>
            Try again
          </Button>
        </Callout>
      )}
      {state.status === 'done' && (
        <Numbers
          // A color being typed is for the series it was typed for.
          key={current?.value}
          analysis={state.analysis}
          config={config}
          lines={lines}
          color={current ? optionColor(current, config, theme) : theme.extra}
          path={lines === each[0] ? 'analysis' : 'analysis.others.*'}
          full={!each.includes(lines) && each.length >= mostAnalyzed}
          onChange={change}
        />
      )}
    </Stack>
  );
}

interface NumbersProps {
  analysis: Analysis;
  config: SeriesChartConfig;
  /** What's chosen for this series. */
  lines: SeriesLines;
  /** The color this series is drawn in. */
  color: string;
  /** Where these settings are in the config. */
  path: string;
  /** Whether as many other series have lines as can. */
  full: boolean;
  onChange: (lines: Partial<SeriesLines>) => void;
}

function Numbers({ analysis, config, lines, color, path, full, onChange }: NumbersProps) {
  const words = useMemo(() => describe(analysis, config), [analysis, config]);
  const used = analysis.settings;
  if (analysis.problem || !words || !used) {
    return analysis.problem && <Text size="sm">{describeProblem(analysis.problem)}</Text>;
  }
  const stacked = config.series[used.series]?.stack !== undefined;
  /** A switch for a line, unless it can't be drawn. */
  const lineSwitch = (name: LineName, drawable = true): Toggle | null =>
    stacked || full || !drawable
      ? null
      : {
          path: `${path}.show.*`,
          on: lines.show.includes(name),
          // In the same order, however they're turned on.
          onChange: (on) => onChange({ show: lineNames.filter((other) => (other === name ? on : lines.show.includes(other))) }),
        };
  /** A button for how a line looks, once it's drawn. */
  const lineStyle = (line: StyledLine, name: string, on = lines.show.some((shown) => shown === line)) =>
    on && !stacked ? (
      <LineStyleButton
        name={name}
        path={`${path}.styles.${line}`}
        seriesColor={color}
        value={lines.styles?.[line]}
        onChange={(style) => {
          const styles = { ...lines.styles, [line]: style };
          if (!style) {
            delete styles[line];
          }
          onChange({ styles: Object.keys(styles).length > 0 ? styles : undefined });
        }}
      />
    ) : null;

  return (
    <>
      <Section title="Lines">
        {(stacked || full) && (
          <Text size="sm" c="dimmed">
            {stacked ? stackedReason : `Up to ${mostAnalyzed} series can have lines. Take them off another one first.`}
          </Text>
        )}
        <LineRow name="Average" value={words.average} toggle={lineSwitch('average')} look={lineStyle('average', 'Average')} />
        <LineRow name="Median" value={words.median} toggle={lineSwitch('median')} look={lineStyle('median', 'Median')} />
        <PercentilesInput
          label="Percentiles"
          description="Such as 90, for the value that 90% are at or below."
          data-path={`${path}.percentiles.*`}
          disabled={full}
          value={used.percentiles}
          onChange={(percentiles) => onChange({ percentiles })}
        />
        {words.percentiles.length > 0 && (
          <Group gap="xs">
            <Group gap="xs" role="list" aria-label="Values at the percentiles">
              {words.percentiles.map((text) => (
                <Text key={text} size="sm" role="listitem">
                  {text}
                </Text>
              ))}
            </Group>
            {lineStyle('percentiles', 'Percentiles', true)}
          </Group>
        )}
      </Section>

      <Section
        title="Trend line"
        info={<AboutRSquared />}
        toggle={lineSwitch('trend', analysis.trend !== null)}
        look={analysis.trend && lineStyle('trend', 'Trend line')}
      >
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
                data-path={`${path}.confidence`}
                size="xs"
                disabled={full}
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
      </Section>
    </>
  );
}

interface Toggle {
  /** Where it is in the config. */
  path: string;
  on: boolean;
  onChange: (on: boolean) => void;
}

interface SectionProps {
  title: string;
  /** An explanation, beside the title. */
  info?: ReactNode;
  /** Draws what the section is about on the chart. Null if it can't be. */
  toggle?: Toggle | null;
  /** Changes how it's drawn, once it is. */
  look?: ReactNode;
  children: ReactNode;
}

function Section({ title, info, toggle, look, children }: SectionProps) {
  return (
    <Stack component="section" aria-label={title} gap={6}>
      <Group gap={6} wrap="nowrap">
        <Title order={4} size="sm">
          {title}
        </Title>
        {info}
        {look}
        {toggle && <LineSwitch {...toggle} aria-label={title} ml="auto" />}
      </Group>
      {children}
    </Stack>
  );
}

function LineSwitch({ path, on, onChange, ...rest }: Toggle & { id?: string; 'aria-label'?: string; ml?: 'auto' }) {
  return <Switch {...rest} size="sm" data-path={path} checked={on} onChange={(event) => onChange(event.currentTarget.checked)} />;
}

/** A line's name and value, with a switch that draws it, and how it looks once it's drawn. */
function LineRow({ name, value, toggle, look }: { name: string; value?: string; toggle: Toggle | null; look?: ReactNode }) {
  const id = useId();
  return (
    <Group gap="sm" wrap="nowrap">
      <Group gap={6} wrap="nowrap" flex={1}>
        <Text size="sm" c="dimmed" {...(toggle && { component: 'label', htmlFor: id })}>
          {name}
        </Text>
        {look}
      </Group>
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
