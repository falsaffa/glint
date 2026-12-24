import {
  Accordion,
  AccordionChevron,
  ActionIcon,
  Autocomplete,
  Box,
  Button,
  Card,
  CloseIcon,
  Collapse,
  Group,
  NumberInput,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  TagsInput,
  Text,
  Textarea,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { useMemo, useState, type ReactNode } from 'react';

import { useChartTheme, useHasOwnColors } from '../ChartColorsProvider';
import {
  canDetect,
  needsMargin,
  textTests,
  type AbTestChartConfig,
  type ChartConfig,
  type ColorRuleConfig,
  type DistributionChartConfig,
  type FunnelChartConfig,
  type MatrixChartConfig,
  type NumberChartConfig,
  type PieChartConfig,
  type ScatterChartConfig,
  type SeriesChartConfig,
  type ShadeConfig,
  type TableChartConfig,
  type TreemapChartConfig,
} from '../config';
import { ArrowDownIcon, ArrowUpIcon } from '../../components/icons';
import type { Path } from '../jsonSchema';
import { likelyControl, resolveChart, type ChartData } from '../resolve';
import { colorAt, seriesColors } from '../theme';
import { validateConfig, type Problem } from '../validate';
import {
  addAxis,
  addItem,
  addSeries,
  addStep,
  axisSide,
  changeType,
  holdsNumbers,
  isNumeric,
  maxSteps,
  moveItem,
  newHighlight,
  removeAxis,
  removeItem,
  seriesSide,
  setColumnShown,
  setHighlightAlong,
  setSeriesSide,
  setValue,
  xValues,
  tableColumnsOf,
  tidyAbTest,
  tidyDistribution,
  tidyTableColumns,
  withTableColumns,
  type Side,
} from './edit';
import { Field, FormContext, useChartForm } from './Field';
import { ChartTypeCard } from './ChartTypePicker';
import { FormatFields } from './FormatFields';
import { SeriesSwatch } from './SeriesSwatch';

interface Props {
  config: ChartConfig;
  /** Used to offer columns and their values. */
  data: ChartData;
  /** Shown next to the fields they concern. */
  problems: Problem[];
  onChange: (config: ChartConfig) => void;
}

/** A form for everything a chart config can hold. The fields depend on the type of chart. */
export function ChartForm({ config, data, problems, onChange }: Props) {
  const state = useMemo(
    () => ({
      config,
      data,
      problems,
      change: (next: ChartConfig) => onChange(tidyAbTest(config, tidyDistribution(config, next, data))),
    }),
    [config, data, problems, onChange],
  );
  return (
    <FormContext value={state}>
      <Stack gap="sm">
        <ChartTypeCard type={config.type} onChange={(type) => onChange(changeType(config, type, data))} />
        {config.type === 'series' && <SeriesChartSections />}
        {config.type === 'pie' && <PieChartSections />}
        {config.type === 'treemap' && <TreemapSections />}
        {config.type === 'scatter' && <ScatterChartSections />}
        {config.type === 'distribution' && <DistributionSections />}
        {config.type === 'funnel' && <FunnelChartSections />}
        {config.type === 'ab-test' && <AbTestSections />}
        {config.type === 'table' && <TableChartSections />}
        {config.type === 'matrix' && <MatrixChartSections />}
        {config.type === 'number' && <NumberChartSections />}
      </Stack>
    </FormContext>
  );
}

/** The form for a series chart, which only works inside one. */
function useSeriesChart() {
  const form = useChartForm();
  return { ...form, config: form.config as SeriesChartConfig };
}

/**
 * The colors each series is drawn in, as the chart draws them: a split series
 * has several, and shifts the colors of the series after it.
 */
function useSeriesColors(config: SeriesChartConfig, data: ChartData): string[][] {
  const theme = useChartTheme();
  return useMemo(() => {
    const checked = validateConfig(config);
    const resolved = checked.ok ? resolveChart(checked.value, data) : null;
    const chart = resolved?.ok && 'series' in resolved.value ? resolved.value : null;
    const drawn = chart ? seriesColors(chart, theme) : [];
    return config.series.map((series, i) => {
      const own = chart ? drawn.filter((_, j) => chart.series[j]!.config === chart.config.series[i]) : [];
      // Until the chart can be drawn, each series has the color its place gives it.
      return own.length > 0 ? own : [colorAt(i, series.color ?? null, config.colors, theme)];
    });
  }, [config, data, theme]);
}

function SeriesChartSections() {
  const { config, data, change } = useSeriesChart();
  const colors = useSeriesColors(config, data);
  return (
    // One section open at a time, so the form stays short.
    <Accordion defaultValue="x" variant="separated">
      <Section id="x" title="X axis">
        <XFields />
      </Section>
      <Section id="series" title="Series">
        {config.series.map((_, i) => (
          <SeriesFields key={i} index={i} colors={colors[i]!} />
        ))}
        <AddButton onClick={() => change(addSeries(config, data))}>Add series</AddButton>
      </Section>
      <Section id="y" title={config.y?.length === 2 ? 'Y axes' : 'Y axis'}>
        <AxisFields index={0} />
        {config.y?.length === 2 && <AxisFields index={1} />}
        {config.y?.length !== 2 && <AddButton onClick={() => change(addAxis(config))}>Add a second Y axis</AddButton>}
      </Section>
      <TitleSection />
      <Section id="layout" title="Layout, legend, and tooltip">
        <Field path={['orientation']} label="Direction" fallback="vertical" />
        <LegendFields />
        <Field path={['tooltip', 'show']} label="Show values when pointing at the chart" fallback={true} />
        {config.tooltip?.show !== false && (
          <Field path={['tooltip', 'shared']} label="List every series at once" fallback={true} />
        )}
        <Field path={['zoom']} label="Allow zooming" fallback={false} />
      </Section>
      <Section id="lines" title="Reference lines">
        {config.referenceLines?.map((_, i) => (
          <ReferenceLineFields key={i} index={i} />
        ))}
        <AddButton onClick={() => change(addItem(config, 'referenceLines', { value: 0 }))}>
          Add a reference line
        </AddButton>
      </Section>
      <HighlightsSection />
      <ColorSection />
    </Accordion>
  );
}

function PieChartSections() {
  const { config, data } = useChartForm();
  const pie = config as PieChartConfig;
  return (
    <Accordion defaultValue="slices" variant="separated">
      <Section id="slices" title="Slices">
        <Pair>
          <Field path={['slices', 'column']} label="Name column" kind="column" required />
          <Field path={['value', 'column']} label="Value column" kind="number-column" required />
        </Pair>
        <FormatFields path={['value', 'format']} label="Value format" />
        <Pair>
          <Field path={['sort']} label="Order" fallback="none" />
          <Field path={['donut']} label="Hole in the middle" fallback={false} />
        </Pair>
      </Section>
      <Section id="labels" title="Labels">
        <Field path={['labels', 'show']} label="Write labels next to the slices" fallback={true} />
        {pie.labels?.show !== false && (
          <Field path={['labels', 'content']} label="Labels show" fallback="name-percent" />
        )}
      </Section>
      <Section id="names" title="Names and colors of slices">
        <SplitValues column={pie.slices.column} data={data} path={['slices']} />
      </Section>
      <TitleSection />
      <Section id="layout" title="Legend and tooltip">
        <LegendFields />
        <Field path={['tooltip', 'show']} label="Show values when pointing at the chart" fallback={true} />
      </Section>
      <ColorSection />
    </Accordion>
  );
}

const tileLabels = { name: 'Name', 'name-value': 'Name and value', 'name-percent': 'Name and percentage' };

function TreemapSections() {
  const { config, data } = useChartForm();
  const treemap = config as TreemapChartConfig;
  return (
    <Accordion defaultValue="tiles" variant="separated">
      <Section id="tiles" title="Tiles">
        <Pair>
          <Field path={['tiles', 'column']} label="Name column" kind="column" required />
          <Field path={['value', 'column']} label="Size column" kind="number-column" required />
        </Pair>
        <FormatFields path={['value', 'format']} label="Size format" />
        <Field
          path={['groupBy', 'column']}
          label="Group by"
          kind="column"
          placeholder="No groups"
          description="Puts tiles with the same value side by side, in one color."
        />
        {!treemap.groupBy && <Field path={['color']} label="Color of every tile" kind="color" />}
      </Section>
      <Section id="labels" title="Labels">
        <Field path={['labels', 'show']} label="Write labels on the tiles" fallback={true} />
        {treemap.labels?.show !== false && (
          <Field path={['labels', 'content']} label="Labels show" fallback="name-value" choiceLabels={tileLabels} />
        )}
      </Section>
      {treemap.groupBy && (
        <Section id="groups" title="Names and colors of groups">
          <SplitValues column={treemap.groupBy.column} data={data} path={['groupBy']} />
        </Section>
      )}
      <Section id="names" title="Names of tiles">
        <SplitValues column={treemap.tiles.column} data={data} path={['tiles']} colors={false} />
      </Section>
      <TitleSection />
      <Section id="layout" title={treemap.groupBy ? 'Legend and tooltip' : 'Tooltip'}>
        {treemap.groupBy && <LegendFields />}
        <Field path={['tooltip', 'show']} label="Show values when pointing at the chart" fallback={true} />
      </Section>
      {treemap.groupBy && <ColorSection />}
    </Accordion>
  );
}

const matrixSorts = { none: "Query's order", name: 'By name', total: 'Largest total first' };

const summaries = {
  none: 'None: one row in each cell',
  sum: 'Sum',
  average: 'Average',
  count: 'Count',
  min: 'Minimum',
  max: 'Maximum',
};

function MatrixChartSections() {
  const { config } = useChartForm();
  const matrix = config as MatrixChartConfig;
  const axis = (name: 'rows' | 'columns', title: string) => (
    <>
      <Pair>
        <Field path={[name, 'column']} label={title} kind="column" required />
        <Field path={[name, 'label']} label="Label" placeholder={matrix[name].column} />
      </Pair>
      <Field path={[name, 'sort']} label="Order" fallback="none" choiceLabels={matrixSorts} />
    </>
  );
  return (
    <Accordion defaultValue="layout" variant="separated">
      <Section id="layout" title="Rows and columns">
        {axis('rows', 'Rows')}
        {axis('columns', 'Columns')}
      </Section>
      <Section id="value" title="Value">
        <Pair>
          <Field path={['value', 'column']} label="Value column" kind="number-column" required />
          <Field path={['value', 'label']} label="Label" placeholder={matrix.value.column} />
        </Pair>
        <FormatFields path={['value', 'format']} label="Value format" />
        <Field
          path={['summary']}
          label="Summary"
          fallback="none"
          choiceLabels={summaries}
          description="How to combine several rows that fall in one cell. Glint never adds them up unless you choose."
        />
        {(matrix.summary ?? 'none') === 'none' ? (
          <Text size="sm" c="dimmed">
            Choose a summary to add totals.
          </Text>
        ) : (
          <Field path={['totals']} label="Show totals" fallback={false} />
        )}
      </Section>
      <Section id="shading" title="Shading">
        <Field path={['shading', 'show']} label="Shade cells by value" fallback={true} />
        {matrix.shading?.show !== false && <ShadeFields path={['shading']} shade={matrix.shading} />}
      </Section>
      <TitleSection />
    </Accordion>
  );
}

const ruleTests: Record<string, string> = {
  is: 'Is',
  'is-not': 'Is not',
  contains: 'Contains',
  'is-empty': 'Is empty',
  'is-not-empty': 'Is not empty',
  equals: 'Equals',
  'not-equals': "Doesn't equal",
  'greater-than': 'Greater than',
  'at-least': 'At least',
  'less-than': 'Less than',
  'at-most': 'At most',
  between: 'Between',
};

const ruleScopes = { cell: 'Only this cell', row: 'The whole row' };

const rowsPerPageChoices = [
  { value: '25', label: '25' },
  { value: '50', label: '50' },
  { value: '100', label: '100' },
  { value: 'all', label: 'All' },
];

function TableChartSections() {
  const state = useChartForm();
  const { config, data, change } = state;
  const table = config as TableChartConfig;
  const rules = table.colorRules ?? [];
  const rowsPerPage = table.rowsPerPage ?? 50;
  // Column settings need the list of columns, which the config leaves out while it's every column.
  const listed = useMemo(
    () => ({
      ...state,
      config: withTableColumns(table, data),
      change: (next: ChartConfig) => change(tidyTableColumns(next as TableChartConfig, data)),
    }),
    [state, table, data, change],
  );
  const columns = tableColumnsOf(table, data);
  const hidden = data.columns.filter((column) => !columns.some((item) => item.column === column.name));

  return (
    <Accordion defaultValue="columns" variant="separated">
      <Section id="columns" title="Columns">
        <FormContext value={listed}>
          {columns.map((item, i) => (
            <ColumnCard key={`${item.column}-${i}`} index={i} name={item.column} count={columns.length} />
          ))}
        </FormContext>
        {hidden.map((column) => (
          <Group key={column.name} gap="sm" wrap="nowrap">
            <Switch
              aria-label={`Show ${column.name}`}
              checked={false}
              onChange={() => change(setColumnShown(table, data, column.name, true))}
            />
            <Text size="sm" c="dimmed" truncate>
              {column.name}
            </Text>
          </Group>
        ))}
      </Section>
      <Section id="rules" title="Color rules">
        <Text size="sm" c="dimmed">
          Tried from the top. The first rule that passes colors the cell, or its row.
        </Text>
        {rules.map((rule, i) => (
          <RuleCard key={i} index={i} rule={rule} count={rules.length} />
        ))}
        <AddButton
          onClick={() =>
            change(
              addItem(table, 'colorRules', { column: columns[0]!.column, test: 'is-empty', background: '#ffe3e3' }),
            )
          }
        >
          Add a color rule
        </AddButton>
      </Section>
      <Section id="rows" title="Rows">
        <Pair>
          <Field path={['sort', 'column']} label="Sort by" kind="column" placeholder="Query's order" />
          {table.sort && <Field path={['sort', 'direction']} label="Direction" fallback="ascending" />}
        </Pair>
        <Stack gap={4}>
          <Text size="sm" fw={500}>
            Rows per page
          </Text>
          <SegmentedControl
            aria-label="Rows per page"
            data-path="rowsPerPage"
            data={rowsPerPageChoices}
            value={String(rowsPerPage)}
            onChange={(choice) => {
              const next = choice === 'all' ? 'all' : Number(choice);
              change(setValue(table, ['rowsPerPage'], next === 50 ? undefined : next));
            }}
          />
        </Stack>
      </Section>
      <TitleSection />
    </Accordion>
  );
}

/** One shown column: a switch to hide it, buttons to move it, and its settings. */
function ColumnCard({ index, name, count }: { index: number; name: string; count: number }) {
  const { config, data, change } = useChartForm();
  const table = config as TableChartConfig;
  const item = table.columns![index]!;
  const [opened, { toggle }] = useDisclosure(false);
  const path = (field: string): Path => ['columns', index, field];
  return (
    <Card withBorder padding="xs">
      <Group gap="sm" wrap="nowrap">
        <Switch
          aria-label={`Show ${name}`}
          data-path="columns.*.column"
          checked
          disabled={count === 1}
          onChange={() => change(setColumnShown(table, data, name, false))}
        />
        <SettingsToggle onClick={toggle} expanded={opened} label={`Settings for ${name}`}>
          {item.heading ?? name}
        </SettingsToggle>
        <ActionIcon
          variant="subtle"
          color="gray"
          aria-label={`Move ${name} up`}
          disabled={index === 0}
          onClick={() => change(moveItem(table, 'columns', index, -1))}
        >
          <ArrowUpIcon />
        </ActionIcon>
        <ActionIcon
          variant="subtle"
          color="gray"
          aria-label={`Move ${name} down`}
          disabled={index === count - 1}
          onClick={() => change(moveItem(table, 'columns', index, 1))}
        >
          <ArrowDownIcon />
        </ActionIcon>
      </Group>
      <Collapse expanded={opened}>
        <Stack gap="sm" pt="sm">
          <Field path={path('heading')} label="Heading" placeholder={name} />
          <FormatFields path={path('format')} label="Format" dates />
          <Pair>
            <Field path={path('align')} label="Alignment" placeholder="Automatic" />
            <Field path={path('width')} label="Width" placeholder="Automatic" />
          </Pair>
          <Switch
            label="Shade by value"
            description="Shows which numbers are large or small."
            size="sm"
            checked={item.shade !== undefined}
            onChange={(event) => change(setValue(table, path('shade'), event.currentTarget.checked ? {} : undefined))}
          />
          {item.shade && <ShadeFields path={path('shade')} shade={item.shade} />}
        </Stack>
      </Collapse>
    </Card>
  );
}

const shadeScales = { 'one-color': 'One color', 'positive-negative': 'Positive and negative' };
const betterWhen = { higher: 'Higher', lower: 'Lower' };

/** How cells are shaded by value, in a matrix or a table's column. */
function ShadeFields({ path, shade }: { path: Path; shade: ShadeConfig | undefined }) {
  return (
    <>
      <Field
        path={[...path, 'scale']}
        label="Scale"
        fallback="one-color"
        choiceLabels={shadeScales}
        description={
          shade?.scale === 'positive-negative'
            ? 'Stronger further from the middle, in your organization’s positive and negative colors.'
            : 'Light for the smallest value, dark for the largest.'
        }
      />
      {shade?.scale === 'positive-negative' ? (
        <Pair>
          <Field path={[...path, 'middle']} label="Middle" placeholder="0" />
          <Field path={[...path, 'better']} label="Better when" fallback="higher" choiceLabels={betterWhen} />
        </Pair>
      ) : (
        <Field path={[...path, 'color']} label="Shade color" kind="color" />
      )}
    </>
  );
}

function SettingsToggle({
  onClick,
  expanded,
  label,
  children,
}: {
  onClick: () => void;
  expanded: boolean;
  label: string;
  children: ReactNode;
}) {
  return (
    <Button
      variant="subtle"
      color="gray"
      size="compact-sm"
      flex={1}
      justify="space-between"
      rightSection={<AccordionChevron style={{ transform: expanded ? 'rotate(180deg)' : undefined }} />}
      aria-expanded={expanded}
      aria-label={label}
      onClick={onClick}
      styles={{ label: { overflow: 'hidden', textOverflow: 'ellipsis' } }}
    >
      {children}
    </Button>
  );
}

/** One color rule: what it tests, and the colors it gives. */
function RuleCard({ index, rule, count }: { index: number; rule: ColorRuleConfig; count: number }) {
  const { config, change } = useChartForm();
  const table = config as TableChartConfig;
  const path = (field: string): Path => ['colorRules', index, field];
  const isText = (textTests as readonly string[]).includes(rule.test);
  const moves = (
    <Group gap={0} wrap="nowrap">
      <ActionIcon
        variant="subtle"
        color="gray"
        aria-label={`Move rule ${index + 1} up`}
        disabled={index === 0}
        onClick={() => change(moveItem(table, 'colorRules', index, -1))}
      >
        <ArrowUpIcon />
      </ActionIcon>
      <ActionIcon
        variant="subtle"
        color="gray"
        aria-label={`Move rule ${index + 1} down`}
        disabled={index === count - 1}
        onClick={() => change(moveItem(table, 'colorRules', index, 1))}
      >
        <ArrowDownIcon />
      </ActionIcon>
    </Group>
  );
  return (
    <ItemCard
      title={`Rule ${index + 1}`}
      extra={moves}
      onRemove={() => change(removeItem(table, 'colorRules', index))}
      removeLabel={`Remove rule ${index + 1}`}
    >
      <Pair>
        <Field path={path('column')} label="Column" kind="column" required />
        <Field path={path('test')} label="Test" choiceLabels={ruleTests} />
      </Pair>
      {isText && rule.test !== 'is-empty' && rule.test !== 'is-not-empty' && (
        <Field path={path('value')} label="Value" />
      )}
      {!isText && (
        <Pair>
          <Field path={path('number')} label={rule.test === 'between' ? 'From' : 'Number'} />
          {rule.test === 'between' && <Field path={path('to')} label="To" />}
        </Pair>
      )}
      <Pair>
        <Field path={path('background')} label="Background" kind="color" placeholder="None" />
        <Field path={path('textColor')} label="Text color" kind="color" placeholder="Black or white" />
      </Pair>
      <Field path={path('scope')} label="Color" fallback="cell" choiceLabels={ruleScopes} />
    </ItemCard>
  );
}

const percentChoices = { first: 'Of the first stage', previous: 'Of the stage before', none: 'No percentage' };

function FunnelChartSections() {
  const { config, data } = useChartForm();
  const funnel = config as FunnelChartConfig;
  return (
    <Accordion defaultValue="stages" variant="separated">
      <Section id="stages" title="Stages">
        <Pair>
          <Field path={['stages', 'column']} label="Stage column" kind="column" required />
          <Field path={['value', 'column']} label="Value column" kind="number-column" required />
        </Pair>
        <FormatFields path={['value', 'format']} label="Value format" />
        <Field
          path={['sort']}
          label="Order"
          fallback="none"
          description="Stages are as wide as their value, and never reordered unless you choose."
        />
      </Section>
      <Section id="labels" title="Labels">
        <Field path={['labels', 'show']} label="Write values next to the stages" fallback={true} />
        {funnel.labels?.show !== false && (
          <Field path={['labels', 'percent']} label="Percentage" fallback="first" choiceLabels={percentChoices} />
        )}
      </Section>
      <Section id="names" title="Names and colors of stages">
        <Field path={['color']} label="Color of every stage" kind="color" />
        <SplitValues column={funnel.stages.column} data={data} path={['stages']} />
      </Section>
      <TitleSection />
      <Section id="layout" title="Tooltip">
        <Field path={['tooltip', 'show']} label="Show values when pointing at the chart" fallback={true} />
      </Section>
    </Accordion>
  );
}

const changeChoices = { percent: 'The percentage', difference: 'The difference', both: 'Both' };

function NumberChartSections() {
  const { config, change } = useChartForm();
  const { compare, over, history } = config as NumberChartConfig;
  return (
    <Accordion defaultValue="value" variant="separated">
      <Section id="value" title="Value">
        <Pair>
          <Field path={['value', 'column']} label="Value column" kind="number-column" required />
          <Field path={['value', 'label']} label="Label" placeholder="None" />
        </Pair>
        <FormatFields path={['value', 'format']} label="Value format" />
      </Section>
      <Section id="over" title="Over">
        <Field
          path={['over', 'column']}
          label="Over column"
          kind="column"
          placeholder="None: the first row"
          description="Puts the rows in order, such as by month. The number is then the latest row's, rather than the first's."
        />
      </Section>
      <Section id="compare" title="Compare with">
        <CompareWithField />
        {compare?.with === 'column' && (
          <Field path={['compare', 'column']} label="Column to compare with" kind="number-column" required />
        )}
        {compare && (
          <>
            <Pair>
              <Field
                path={['compare', 'label']}
                label="Label"
                placeholder={compare.with === 'column' ? (compare.column ?? 'The column') : 'Automatic'}
                suggestions={compare.with === 'column' ? ['target', 'last year'] : ['last month', 'last week', 'yesterday']}
              />
              <Field path={['compare', 'show']} label="The change shows" fallback="percent" choiceLabels={changeChoices} />
            </Pair>
            <Switch
              label="Reverse the colors"
              description="Down is green and up is red, such as for costs or refunds."
              size="sm"
              data-path="compare.good"
              checked={compare.good === 'down'}
              onChange={(event) =>
                change(setValue(config, ['compare', 'good'], event.currentTarget.checked ? 'down' : undefined))
              }
            />
          </>
        )}
      </Section>
      <Section id="history" title="History">
        <Switch
          label="Show a line of the values up to the latest"
          description={over ? undefined : 'Choose an over column first, to put the values in order.'}
          size="sm"
          data-path="history"
          checked={history !== undefined}
          disabled={!over && !history}
          onChange={(event) => {
            // An empty history is shown, with every setting at its default.
            const next: NumberChartConfig = { ...(config as NumberChartConfig), history: {} };
            if (!event.currentTarget.checked) {
              delete next.history;
            }
            change(next);
          }}
        />
        {history && (
          <Pair>
            <Field path={['history', 'last']} label="How many values" placeholder="All of them" />
            <Field path={['history', 'color']} label="Color" kind="color" />
          </Pair>
        )}
      </Section>
      <TitleSection />
    </Accordion>
  );
}

/** Nothing, the previous value, or another column. Choosing nothing removes the comparison. */
function CompareWithField() {
  const { config, data, problems, change } = useChartForm();
  const number = config as NumberChartConfig;
  const { compare, over } = number;
  const problem = problems.find(({ path }) => path[0] === 'compare' && path[1] === 'with');
  const choose = (choice: string | null) => {
    const next = { ...number };
    if (choice === 'previous' || choice === 'column') {
      const { column, ...kept } = compare ?? {};
      const other =
        column ??
        data.columns.find((item, i) => item.name !== number.value.column && isNumeric(data, i))?.name ??
        '';
      next.compare = choice === 'column' ? { ...kept, with: 'column', column: other } : { ...kept, with: 'previous' };
    } else {
      delete next.compare;
    }
    change(next);
  };
  return (
    <Select
      label="Compare with"
      size="sm"
      data-path="compare.with"
      error={problem?.message}
      description={over ? undefined : 'Choose an over column to compare with the previous value.'}
      data={[
        { value: 'none', label: 'Nothing' },
        { value: 'previous', label: 'The previous value', disabled: !over && compare?.with !== 'previous' },
        { value: 'column', label: 'Another column' },
      ]}
      value={compare?.with ?? 'none'}
      onChange={choose}
      allowDeselect={false}
    />
  );
}

const binChoices = {
  auto: 'Automatic',
  value: 'A bar for each value',
  width: 'Bins of one width',
  count: 'A number of bins',
};
const measures = { share: 'Share of the total', count: 'Count' };

function DistributionSections() {
  const { config, data } = useChartForm();
  const { values, bins } = config as DistributionChartConfig;
  const numbers = holdsNumbers(data, values.column);
  return (
    <Accordion defaultValue="values" variant="separated">
      <Section id="values" title="Values">
        <Pair>
          <Field path={['values', 'column']} label="Value column" kind="number-column" required />
          <Field path={['counts', 'column']} label="Count column" kind="number-column" placeholder="Each row is one" />
        </Pair>
        <Text size="xs" c="dimmed">
          Glint counts the rows for you. Choose a count column only if the query has counted them already.
        </Text>
        {numbers && <FormatFields path={['values', 'format']} label="Value format" />}
        <Pair>
          <Field path={['values', 'label']} label="Axis label" />
          <Field path={['measure']} label="Bars show" fallback="share" choiceLabels={measures} />
        </Pair>
        {!numbers && <Field path={['sort']} label="Order" fallback="none" />}
      </Section>
      {numbers && (
        <Section id="bins" title="Bins">
          <Field path={['bins', 'by']} label="Bars" fallback="auto" choiceLabels={binChoices} />
          {bins?.by === 'width' && <Field path={['bins', 'width']} label="Bin width" placeholder="Automatic" />}
          {bins?.by === 'count' && (
            <Field
              path={['bins', 'count']}
              label="Number of bins"
              placeholder="Automatic"
              description="About this many, since widths are rounded."
            />
          )}
          <Pair>
            <Field path={['bins', 'from']} label="Start at" placeholder="Automatic" />
            <Field path={['bins', 'to']} label="End at" placeholder="Automatic" />
          </Pair>
          <Text size="xs" c="dimmed">
            Values outside these share one bar at that end, so none are left out.
          </Text>
        </Section>
      )}
      {numbers && (
        <Section id="lines" title="Lines">
          <Field path={['markers', 'median']} label="Median" description="Half of the values are at or below it." fallback={false} />
          <PercentilesField />
          <Field path={['markers', 'average']} label="Average" fallback={false} />
        </Section>
      )}
      <Section id="labels" title="Labels and color">
        <Field path={['labels', 'show']} label="Write values above the bars" fallback={false} />
        <Field path={['color']} label="Color of the bars" kind="color" />
      </Section>
      <TitleSection />
      <Section id="layout" title="Tooltip">
        <Field path={['tooltip', 'show']} label="Show values when pointing at the chart" fallback={true} />
      </Section>
    </Accordion>
  );
}

/** Chooses which percentiles have lines: common ones from a list, or any others typed in. */
function PercentilesField() {
  const { config, problems, change } = useChartForm();
  const { percentiles = [] } = (config as DistributionChartConfig).markers ?? {};
  const problem = problems.find(({ path }) => path[0] === 'markers' && path[1] === 'percentiles');
  return (
    <TagsInput
      label="Percentiles"
      description="Such as 90, for the value that 90% are at or below."
      error={problem?.message}
      size="sm"
      data-path="markers.percentiles.*"
      placeholder={percentiles.length === 0 ? 'None' : undefined}
      data={['10', '25', '75', '90', '95', '99']}
      value={percentiles.map(String)}
      onChange={(tags) => {
        // People may type "90%" or "90th". Anything that isn't a percentile doesn't become a tag.
        const chosen = tags
          .map((tag) => Number(tag.trim().replace(/(%|st|nd|rd|th)$/i, '')))
          .filter((percent) => percent >= 0.1 && percent <= 99.9);
        const unique = [...new Set(chosen)].sort((a, b) => a - b);
        change(setValue(config, ['markers', 'percentiles'], unique.length > 0 ? unique : undefined));
      }}
      maxTags={10}
      acceptValueOnBlur
    />
  );
}

const abTestLayouts = { steps: 'Groups side by side', funnels: 'A funnel for each group', numbers: 'Only the results' };
const abTestShows = {
  different: 'Different from control (two-sided)',
  higher: 'Higher than control (one-sided)',
  lower: 'Lower than control (one-sided)',
  'higher-by': 'Higher by at least a margin',
  'lower-by': 'Lower by at least a margin',
  'not-lower': 'Not lower, within a margin',
  'not-higher': 'Not higher, within a margin',
  same: 'The same, within a margin',
};

function AbTestSections() {
  const { config, data, change } = useChartForm();
  const test = config as AbTestChartConfig;
  const { groups, steps } = test;
  const { show } = test.test ?? {};
  const index = data.columns.findIndex(({ name }) => name === groups.column);
  const keys = index < 0 ? [] : [...new Set(data.rows.map((row) => row[index] ?? 'null'))];
  const nameOf = (key: string) => groups.names?.[key] ?? key;
  const control = likelyControl(keys);
  const stepName = ({ column, label }: (typeof steps)[number]) => label ?? column;
  const goals = steps.slice(1).filter(({ column }, i, all) => all.findIndex((step) => step.column === column) === i);
  return (
    <Accordion defaultValue="groups" variant="separated">
      <Section id="groups" title="Groups and steps">
        <Pair>
          <Field path={['groups', 'column']} label="Group column" kind="column" required />
          <Field
            path={['groups', 'control']}
            label="Control"
            placeholder={control === undefined ? 'Automatic' : nameOf(control)}
            options={keys.map((key) => ({ value: key, label: nameOf(key) }))}
          />
        </Pair>
        <Field
          path={['goal']}
          label="Goal"
          placeholder={goals.length > 0 ? stepName(goals.at(-1)!) : 'The last step'}
          options={goals.map((step) => ({ value: step.column, label: stepName(step) }))}
        />
        <Text size="xs" c="dimmed">
          One row for each group. The first step is everyone in it.
        </Text>
        {steps.map((step, i) => (
          <StepCard key={i} index={i} name={stepName(step)} count={steps.length} />
        ))}
        {steps.length < maxSteps && <AddButton onClick={() => change(addStep(test, data))}>Add a step</AddButton>}
      </Section>
      <Section id="test" title="Test">
        <Field path={['test', 'show']} label="What to show" fallback="different" choiceLabels={abTestShows} />
        {needsMargin(show) && <Field path={['test', 'margin']} label="Margin, in points" placeholder="Such as 1" />}
        <ConfidenceField />
        <Pair>
          {canDetect(show) && (
            <Field path={['test', 'detect']} label="Smallest difference that matters" placeholder="Difference so far" />
          )}
          <Field
            path={['test', 'power']}
            label="Chance of detecting it"
            fallback={80}
            choiceLabels={{ 80: '80%', 90: '90%' }}
          />
        </Pair>
        <Text size="xs" c="dimmed">
          {canDetect(show) ? 'These are for the users needed. The difference is in points.' : 'This is for the users needed.'}
        </Text>
        <Field
          path={['test', 'correct']}
          label="Correct for several variants"
          description="Keeps the odds of a false alarm the same, however many variants there are."
          fallback={true}
        />
      </Section>
      <Section id="layout" title="Layout and tooltip">
        <Field path={['layout']} label="Layout" fallback="steps" choiceLabels={abTestLayouts} />
        <Field path={['tooltip', 'show']} label="Show details when pointing at the chart" fallback={true} />
      </Section>
      <Section id="names" title="Names and colors of groups">
        <SplitValues column={groups.column} data={data} path={['groups']} />
      </Section>
      <TitleSection />
    </Accordion>
  );
}

function StepCard({ index, name, count }: { index: number; name: string; count: number }) {
  const { config, change } = useChartForm();
  const move = (step: -1 | 1) => change(moveItem(config, 'steps', index, step));
  return (
    <ItemCard
      title={index === 0 ? `${name} (everyone)` : name}
      extra={
        <Group gap={0} wrap="nowrap">
          <ActionIcon variant="subtle" color="gray" aria-label={`Move ${name} up`} disabled={index === 0} onClick={() => move(-1)}>
            <ArrowUpIcon />
          </ActionIcon>
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label={`Move ${name} down`}
            disabled={index === count - 1}
            onClick={() => move(1)}
          >
            <ArrowDownIcon />
          </ActionIcon>
        </Group>
      }
      onRemove={count > 2 ? () => change(removeItem(config, 'steps', index)) : undefined}
      removeLabel={`Remove ${name}`}
    >
      <Pair>
        <Field path={['steps', index, 'column']} label="Column" kind="number-column" required />
        <Field path={['steps', index, 'label']} label="Name" placeholder={name} />
      </Pair>
    </ItemCard>
  );
}

const confidences = ['90', '95', '99'];

/** The usual levels of confidence, or another one typed in. */
function ConfidenceField() {
  const { config, change } = useChartForm();
  const { confidence = 95 } = (config as AbTestChartConfig).test ?? {};
  const [typing, setTyping] = useState(false);
  const other = typing || !confidences.includes(String(confidence));
  return (
    <Pair>
      <Select
        label="Confidence"
        size="sm"
        data-path="test.confidence"
        data={[...confidences.map((value) => ({ value, label: `${value}%` })), { value: 'other', label: 'Another level' }]}
        value={other ? 'other' : String(confidence)}
        onChange={(next) => {
          setTyping(next === 'other');
          if (next !== 'other') {
            change(setValue(config, ['test', 'confidence'], next === '95' ? undefined : Number(next)));
          }
        }}
        allowDeselect={false}
      />
      {other && <Field path={['test', 'confidence']} label="Level, in percent" placeholder="95" />}
    </Pair>
  );
}

function ScatterChartSections() {
  const { config, data } = useChartForm();
  const scatter = config as ScatterChartConfig;
  const axis = (name: 'x' | 'y') => (
    <>
      <Field path={[name, 'column']} label="Column" kind={name === 'y' ? 'number-column' : 'column'} required />
      <FormatFields path={[name, 'format']} label="Format" dates={name === 'x'} />
      <Pair>
        <Field path={[name, 'label']} label="Axis label" />
        <Field path={[name, 'scale']} label="Scale" fallback="linear" />
      </Pair>
      <Pair>
        <Field path={[name, 'min']} label="Minimum" placeholder="Automatic" />
        <Field path={[name, 'max']} label="Maximum" placeholder="Automatic" />
      </Pair>
      <Field path={[name, 'gridLines']} label="Grid lines" fallback={true} />
    </>
  );
  return (
    <Accordion defaultValue="x" variant="separated">
      <Section id="x" title="X axis">
        {axis('x')}
      </Section>
      <Section id="y" title="Y axis">
        {axis('y')}
      </Section>
      <Section id="points" title="Points">
        <Field
          path={['pointName']}
          label="Point name"
          kind="column"
          placeholder="None"
          description="Shown first when pointing at a point."
        />
        <Field path={['size', 'column']} label="Size by" kind="number-column" placeholder="Same size" />
        {scatter.size && (
          <>
            <Field path={['size', 'label']} label="Size label" placeholder={scatter.size.column} />
            <FormatFields path={['size', 'format']} label="Size format" />
          </>
        )}
        <Field path={['colorBy', 'column']} label="Color by" kind="column" placeholder="One color" />
        {scatter.colorBy ? (
          <SplitValues column={scatter.colorBy.column} data={data} path={['colorBy']} />
        ) : (
          <Field path={['color']} label="Color" kind="color" />
        )}
      </Section>
      <TitleSection />
      <Section id="layout" title="Legend and tooltip">
        <LegendFields />
        <Field path={['tooltip', 'show']} label="Show values when pointing at the chart" fallback={true} />
      </Section>
      <ColorSection />
    </Accordion>
  );
}

function TitleSection() {
  const { config } = useChartForm();
  return (
    <Section id="title" title="Title">
      <Field path={['title', 'text']} label="Title" />
      <Field path={['title', 'subtitle']} label="Subtitle" />
      {config.title && <Field path={['title', 'align']} label="Position" fallback="left" />}
    </Section>
  );
}

function LegendFields() {
  return (
    <Pair>
      <Field path={['legend', 'show']} label="Legend" kind="show" />
      <Field path={['legend', 'position']} label="Legend position" fallback="top" />
    </Pair>
  );
}

function ColorSection() {
  return (
    <Section id="colors" title="Colors">
      <ColorFields />
    </Section>
  );
}

function ColorFields() {
  const { config, change } = useChartForm();
  const { palette } = useChartTheme();
  const hasOwn = useHasOwnColors();
  const colors = 'colors' in config ? config.colors : undefined;
  return (
    <>
      <SegmentedControl
        aria-label="Colors"
        data={[
          { value: 'default', label: 'Default' },
          { value: 'custom', label: 'Custom' },
        ]}
        value={colors ? 'custom' : 'default'}
        onChange={(choice) => change(setValue(config, ['colors'], choice === 'custom' ? [...palette] : undefined))}
      />
      <Text size="sm" c="dimmed">
        {colors
          ? 'Taken in order. They stay the same in light and dark mode.'
          : `${hasOwn ? 'Your organization’s colors' : 'Glint’s own colors'}, which adapt to light and dark mode.`}
      </Text>
      {colors?.map((_, i) => (
        <Group key={i} align="flex-end" wrap="nowrap">
          <Box flex={1}>
            <Field path={['colors', i]} label={`Color ${i + 1}`} kind="color" />
          </Box>
          <RemoveButton label={`Remove color ${i + 1}`} onClick={() => change(removeItem(config, 'colors', i))} />
        </Group>
      ))}
      {colors && <AddButton onClick={() => change(addItem(config, 'colors', palette[0]))}>Add a color</AddButton>}
    </>
  );
}

function XFields() {
  return (
    <>
      <Field path={['x', 'column']} label="Column" kind="column" required />
      <Pair>
        <Field path={['x', 'type']} label="Treat values as" fallback="auto" />
        <Field path={['x', 'sort']} label="Sort" placeholder="Automatic" />
      </Pair>
      <FormatFields path={['x', 'format']} label="Format" dates />
      <Pair>
        <Field path={['x', 'label']} label="Axis label" />
        <Field path={['x', 'tickAngle']} label="Tilt labels" placeholder="0°" />
      </Pair>
    </>
  );
}

function SeriesFields({ index, colors }: { index: number; colors: string[] }) {
  const { config, data, change } = useSeriesChart();
  const [open, { toggle }] = useDisclosure(false);
  const series = config.series[index]!;
  const path = (...rest: Path): Path => ['series', index, ...rest];
  const stacks = [...new Set(config.series.flatMap((item) => item.stack ?? []))];
  // Two axes on the same side can't be told apart by side, so they're chosen by name.
  const twoOnOneSide = config.y?.length === 2 && axisSide(config, 0) === axisSide(config, 1);

  return (
    <ItemCard
      title={series.name ?? series.column}
      extra={<SeriesSwatch series={series} colors={colors} />}
      onRemove={config.series.length > 1 ? () => change(removeItem(config, 'series', index)) : undefined}
      removeLabel={`Remove series ${index + 1}`}
    >
      <Group gap="xs" wrap="nowrap" grow>
        <SegmentedControl
          aria-label="Type"
          data-path="series.*.type"
          data={[
            { value: 'bar', label: 'Bars' },
            { value: 'line', label: 'Line' },
          ]}
          value={series.type}
          onChange={(type) => change(setValue(config, path('type'), type))}
        />
        {!twoOnOneSide && (
          <SegmentedControl
            aria-label="Y axis"
            data-path="series.*.axis"
            data={[
              { value: 'left', label: 'Left axis' },
              { value: 'right', label: 'Right axis' },
            ]}
            value={seriesSide(config, index)}
            onChange={(side) => change(setSeriesSide(config, index, side as Side))}
          />
        )}
      </Group>
      <Field path={path('name')} label="Name" placeholder={series.column} />
      <Pair>
        <Field path={path('column')} label="Y column" kind="number-column" required />
        <Field path={path('splitBy', 'column')} label="Split by" kind="column" placeholder="Don't split" />
      </Pair>
      {twoOnOneSide && <AxisPicker path={path('axis')} />}
      <Button
        variant="light"
        color="gray"
        size="compact-sm"
        onClick={toggle}
        aria-expanded={open}
        rightSection={
          <AccordionChevron
            size={14}
            style={{ transform: open ? 'rotate(180deg)' : undefined, transition: 'transform 150ms ease' }}
          />
        }
        style={{ alignSelf: 'flex-start' }}
      >
        {open ? 'Fewer settings' : 'More settings'}
      </Button>
      <Collapse expanded={open}>
        <Stack gap="sm">
          <Field
            path={path('stack')}
            label="Stack group"
            placeholder="Not stacked"
            suggestions={stacks.length > 0 ? stacks : ['total']}
          />
          {series.splitBy ? (
            <SplitValues column={series.splitBy.column} data={data} path={path('splitBy')} />
          ) : (
            <Field path={path('color')} label="Color" kind="color" />
          )}
          {series.type === 'bar' && (
            <Pair>
              <Field path={path('bar', 'width')} label="Bar width" placeholder="Automatic" />
              <Field path={path('bar', 'radius')} label="Corner roundness" placeholder="4" />
            </Pair>
          )}
          {series.type === 'line' && (
            <>
              <Pair>
                <Field path={path('line', 'curve')} label="Curve" fallback="straight" />
                <Field path={path('line', 'style')} label="Line style" fallback="solid" />
              </Pair>
              <Field path={path('line', 'width')} label="Line width" placeholder="2" />
              <Field path={path('line', 'points')} label="Show points" fallback={false} />
              <Field path={path('line', 'area')} label="Fill the area below" fallback={false} />
            </>
          )}
          <Field path={path('missing')} label="Missing values" fallback="gap" />
          {/* The tooltip uses it too, so it's here whether or not the values are written on the chart. */}
          <FormatFields path={path('labels', 'format')} label="Value format" />
          <Field path={path('labels', 'show')} label="Write values on the chart" fallback={false} />
        </Stack>
      </Collapse>
    </ItemCard>
  );
}

/** Enough to name and color by hand. Beyond this, the JSON is the better place. */
const maxSplitValues = 20;

interface SplitValuesProps {
  column: string;
  data: ChartData;
  path: Path;
  /** Whether each value can have its own color, as well as a name. */
  colors?: boolean;
}

/** Names and colors for each value that a series is split by. */
function SplitValues({ column, data, path, colors = true }: SplitValuesProps) {
  const index = data.columns.findIndex((item) => item.name === column);
  const values = useMemo(
    () => (index < 0 ? [] : [...new Set(data.rows.map((row) => row[index] ?? 'null'))]),
    [data, index],
  );
  return (
    <>
      {values.slice(0, maxSplitValues).map((value) => (
        <Pair key={value}>
          <Field path={[...path, 'names', value]} label={`Name for ${value}`} placeholder={value} />
          {colors && <Field path={[...path, 'colors', value]} label={`Color for ${value}`} kind="color" />}
        </Pair>
      ))}
      {values.length > maxSplitValues && (
        <Text size="xs" c="dimmed">
          Showing {maxSplitValues} of {values.length} values. Use the JSON to change the others.
        </Text>
      )}
    </>
  );
}

function AxisFields({ index }: { index: number }) {
  const { config, change } = useSeriesChart();
  const path = (field: string): Path => ['y', index, field];
  const fields = (
    <>
      <Pair>
        <Field path={path('label')} label="Axis label" />
        <Field path={path('position')} label="Position" fallback={index === 0 ? 'left' : 'right'} />
      </Pair>
      <FormatFields path={path('format')} label="Format" />
      <Pair>
        <Field path={path('min')} label="Minimum" placeholder="Automatic" />
        <Field path={path('max')} label="Maximum" placeholder="Automatic" />
      </Pair>
      <Field path={path('scale')} label="Scale" fallback="linear" />
      <Field path={path('gridLines')} label="Grid lines" fallback={index === 0} />
    </>
  );
  if (config.y?.length !== 2) {
    return fields;
  }
  return (
    <ItemCard
      title={axisName(config, index)}
      onRemove={() => change(removeAxis(config, index))}
      removeLabel={`Remove Y axis ${index + 1}`}
    >
      {fields}
    </ItemCard>
  );
}

function axisName(config: SeriesChartConfig, index: number): string {
  const axis = config.y![index]!;
  const side = axis.position ?? (index === 0 ? 'left' : 'right');
  return axis.label ? `${axis.label} (${side})` : `${side === 'left' ? 'Left' : 'Right'} axis`;
}

/** Chooses one of two axes. Their IDs stay out of sight. */
function AxisPicker({ path }: { path: Path }) {
  const { config, change } = useSeriesChart();
  const lists = { series: config.series, referenceLines: config.referenceLines, highlights: config.highlights };
  const item = lists[path[0] as keyof typeof lists]?.[path[1] as number];
  const axes = config.y!;
  return (
    <Select
      label="Y axis"
      size="sm"
      data-path={`${path[0]}.*.axis`}
      data={axes.map((axis, i) => ({ value: axis.id, label: axisName(config, i) }))}
      value={item?.axis ?? axes[0]!.id}
      onChange={(id) => change(setValue(config, path, id))}
      allowDeselect={false}
    />
  );
}

function ReferenceLineFields({ index }: { index: number }) {
  const { config, change } = useSeriesChart();
  const path = (field: string): Path => ['referenceLines', index, field];
  return (
    <ItemCard
      title={config.referenceLines![index]!.label ?? `Line ${index + 1}`}
      onRemove={() => change(removeItem(config, 'referenceLines', index))}
      removeLabel={`Remove reference line ${index + 1}`}
    >
      <Pair>
        <Field path={path('value')} label="Value" />
        <Field path={path('label')} label="Label" />
      </Pair>
      <Field path={path('color')} label="Color" kind="color" />
      {config.y?.length === 2 && <AxisPicker path={path('axis')} />}
    </ItemCard>
  );
}

/** Bands that mark part of the chart, along X or Y. */
function HighlightsSection() {
  const { config, data, change } = useSeriesChart();
  // Which highlights the current result can't show, and why.
  const hidden = useMemo(() => {
    const checked = validateConfig(config);
    const resolved = checked.ok ? resolveChart(checked.value, data) : null;
    return resolved?.ok && resolved.value.type === 'series' ? resolved.value.highlights.hidden : [];
  }, [config, data]);
  return (
    <Section id="highlights" title="Highlights">
      {config.highlights?.map((_, i) => (
        <HighlightFields key={i} index={i} hidden={hidden.find((item) => item.index === i)?.reason} />
      ))}
      {(config.highlights?.length ?? 0) < 20 && (
        <AddButton onClick={() => change(addItem(config, 'highlights', newHighlight(config, data)))}>Add a highlight</AddButton>
      )}
    </Section>
  );
}

function HighlightFields({ index, hidden }: { index: number; hidden: string | undefined }) {
  const { config, change } = useSeriesChart();
  const item = config.highlights![index]!;
  return (
    <ItemCard
      title={item.label || `Highlight ${index + 1}`}
      onRemove={() => change(removeItem(config, 'highlights', index))}
      removeLabel={`Remove highlight ${index + 1}`}
    >
      <HighlightInputs index={index} hidden={hidden} />
    </ItemCard>
  );
}

interface HighlightBoxProps {
  /** The chart, with the highlight in its list. */
  config: SeriesChartConfig;
  data: ChartData;
  problems: Problem[];
  index: number;
  /** Why the chart can't show it, if it can't. */
  hidden: string | undefined;
  onChange: (config: SeriesChartConfig) => void;
  /** Switches between X and Y, where that's more than the form's guess, as after a drag. */
  onAlong?: (along: 'x' | 'y') => void;
}

/** The fields of one highlight, for the box that marking it on the chart opens. */
export function HighlightBoxFields({ config, data, problems, index, hidden, onChange, onAlong }: HighlightBoxProps) {
  const state = useMemo(
    () => ({ config, data, problems, change: (next: ChartConfig) => onChange(next as SeriesChartConfig) }),
    [config, data, problems, onChange],
  );
  return (
    <FormContext value={state}>
      <HighlightInputs index={index} hidden={hidden} onAlong={onAlong} inBox />
    </FormContext>
  );
}

interface HighlightInputsProps {
  index: number;
  hidden: string | undefined;
  onAlong?: (along: 'x' | 'y') => void;
  /** In the box beside the chart, which starts at the label. */
  inBox?: boolean;
}

function HighlightInputs({ index, hidden, onAlong, inBox = false }: HighlightInputsProps) {
  const { config, data, problems, change } = useSeriesChart();
  const item = config.highlights![index]!;
  const path = (field: string): Path => ['highlights', index, field];
  const along = item.along ?? 'x';
  const values = useMemo(() => xValues(config, data), [config, data]);
  const problemAt = (field: string) =>
    problems.find(({ path: at }) => at.length === 3 && at[0] === 'highlights' && at[1] === index && at[2] === field)?.message;
  const end = (field: 'from' | 'to', label: string) =>
    along === 'y' ? (
      <NumberInput
        label={label}
        size="sm"
        data-path={`highlights.*.${field}`}
        error={problemAt(field)}
        thousandSeparator=","
        value={typeof item[field] === 'number' ? item[field] : ''}
        onChange={(next) => typeof next === 'number' && change(setValue(config, path(field), next))}
      />
    ) : (
      <Autocomplete
        label={label}
        size="sm"
        data-path={`highlights.*.${field}`}
        error={problemAt(field)}
        data={values}
        limit={200}
        value={String(item[field])}
        // A number axis takes numbers as they're typed.
        onChange={(next) => change(setValue(config, path(field), next))}
      />
    );
  return (
    <>
      <SegmentedControl
        size="xs"
        data-path="highlights.*.along"
        aria-label="Along"
        data={[
          { value: 'x', label: 'Along X, a stretch' },
          { value: 'y', label: 'Along Y, a zone' },
        ]}
        value={along}
        onChange={(next) =>
          onAlong ? onAlong(next as 'x' | 'y') : change(setHighlightAlong(config, data, index, next as 'x' | 'y'))
        }
      />
      <Pair>
        {end('from', 'From')}
        {end('to', 'To')}
      </Pair>
      {hidden && (
        <Text size="xs" c="dimmed">
          {hidden}
        </Text>
      )}
      {along === 'y' && config.y?.length === 2 && <AxisPicker path={path('axis')} />}
      <Field path={path('label')} label="Label" placeholder="Such as “Spring promotion”" autoFocus={inBox} />
      <Field path={path('showLabel')} label="Show the label on the chart" fallback={true} />
      <Textarea
        label="Note"
        description="Shown when someone points at it."
        size="sm"
        autosize
        minRows={2}
        maxLength={500}
        data-path="highlights.*.note"
        error={problemAt('note')}
        value={item.note ?? ''}
        onChange={(event) => change(setValue(config, path('note'), event.currentTarget.value || undefined))}
      />
      <Field path={path('color')} label="Color" kind="color" placeholder="Gray" />
    </>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <Accordion.Item value={id}>
      <Accordion.Control>{title}</Accordion.Control>
      <Accordion.Panel>
        <Stack gap="sm">{children}</Stack>
      </Accordion.Panel>
    </Accordion.Item>
  );
}

interface ItemCardProps {
  title: string;
  /** Shown after the title, such as a picture of the series. */
  extra?: ReactNode;
  onRemove?: () => void;
  removeLabel: string;
  children: ReactNode;
}

function ItemCard({ title, extra, onRemove, removeLabel, children }: ItemCardProps) {
  return (
    <Card withBorder padding="sm">
      <Stack gap="sm">
        <Group justify="space-between" wrap="nowrap">
          <Group gap="xs" wrap="nowrap" miw={0}>
            <Text fw={600} size="sm" truncate>
              {title}
            </Text>
            {extra}
          </Group>
          {onRemove && <RemoveButton label={removeLabel} onClick={onRemove} />}
        </Group>
        {children}
      </Stack>
    </Card>
  );
}

function Pair({ children }: { children: ReactNode }) {
  return (
    <SimpleGrid cols={2} spacing="sm">
      {children}
    </SimpleGrid>
  );
}

function AddButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button variant="light" size="compact-sm" onClick={onClick} style={{ alignSelf: 'flex-start' }}>
      {children}
    </Button>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <ActionIcon variant="subtle" color="gray" aria-label={label} onClick={onClick}>
      <CloseIcon size="16" />
    </ActionIcon>
  );
}
