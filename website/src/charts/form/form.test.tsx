import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test } from 'vitest';

import { sampleData } from '../../features/playground/samples';
import { chartJsonSchema, type ChartConfig, type SeriesChartConfig } from '../config';
import type { JsonSchema } from '../jsonSchema';
import { resolveChart } from '../resolve';
import { chartThemes } from '../theme';
import { validateConfig } from '../validate';
import { ChartForm } from './ChartForm';
import { addAxis, addSeries, removeAxis, removeItem, setValue } from './edit';

const base: SeriesChartConfig = { version: 1, type: 'series', x: { column: 'week' }, series: [{ type: 'bar', column: 'revenue' }] };

const twoAxes: SeriesChartConfig = {
  ...base,
  y: [{ id: 'money' }, { id: 'rate' }],
  series: [
    { type: 'bar', column: 'revenue' },
    { type: 'line', column: 'conversion_rate', axis: 'rate' },
  ],
  referenceLines: [{ value: 1, axis: 'rate' }],
};

describe('changing a config', () => {
  test('keeps everything else, and drops what becomes empty', () => {
    const config: SeriesChartConfig = { ...base, series: [{ type: 'line', column: 'revenue', line: { area: true }, missing: 'zero' }] };
    expect(setValue(config, ['series', 0, 'line', 'area'], undefined).series).toEqual([
      { type: 'line', column: 'revenue', missing: 'zero' },
    ]);
    expect(config.series[0]!.line).toEqual({ area: true });
  });

  test('drops settings that belong to the other chart type', () => {
    const config: SeriesChartConfig = { ...base, series: [{ type: 'bar', column: 'revenue', bar: { width: 9 }, name: 'A' }] };
    expect(setValue(config, ['series', 0, 'type'], 'line').series).toEqual([{ type: 'line', column: 'revenue', name: 'A' }]);
  });

  test('forgets names and colors when splitting by another column', () => {
    const split = { column: 'quarter', names: { Q1: 'First' } };
    const config: SeriesChartConfig = { ...base, series: [{ type: 'bar', column: 'revenue', splitBy: split }] };
    expect(setValue(config, ['series', 0, 'splitBy', 'column'], 'week').series[0]!.splitBy).toEqual({ column: 'week' });
    expect(setValue(config, ['series', 0, 'splitBy', 'column'], undefined).series).toEqual(base.series);
  });

  test('creates the axis and title when first needed, and removes them again', () => {
    const labeled = setValue(base, ['y', 0, 'label'], 'Revenue');
    expect(labeled.y).toEqual([{ id: 'axis1', label: 'Revenue' }]);
    expect(setValue(labeled, ['y', 0, 'label'], undefined)).toEqual(base);
    const subtitled = setValue(base, ['title', 'subtitle'], 'Weekly');
    expect(validateConfig(subtitled).ok).toBe(true);
    expect(setValue(subtitled, ['title', 'subtitle'], undefined)).toEqual(base);
  });

  test('moves everything off an axis that is removed', () => {
    const next = removeAxis(twoAxes, 1);
    expect(validateConfig(next).ok).toBe(true);
    expect(next.y).toBeUndefined();
    expect(next.series[1]).not.toHaveProperty('axis');
    expect(next.referenceLines).toEqual([{ value: 1 }]);
  });

  test('adds parts that work straight away', () => {
    const config = addAxis(addSeries(base, sampleData));
    expect(config.series[1]).toEqual({ type: 'bar', column: 'week_of_quarter' });
    const valid = validateConfig(config);
    expect(valid.ok && resolveChart(valid.value, sampleData).ok).toBe(true);
  });

  test('removes a list along with its last item', () => {
    expect(removeItem({ ...base, colors: ['red'] }, 'colors', 0)).toEqual(base);
  });
});

/** Shows the form, and reports the config it has produced. */
function show<T extends ChartConfig>(initial: T) {
  const latest = { config: initial };
  function Harness() {
    const [config, setConfig] = useState<ChartConfig>(initial);
    const checked = validateConfig(config);
    return (
      <ChartForm
        config={config}
        data={sampleData}
        problems={checked.ok ? [] : checked.problems}
        onChange={(next) => {
          latest.config = next as T;
          setConfig(next);
        }}
      />
    );
  }
  const { container } = render(
    // Closed sections render later by default, which a test can't wait for.
    <MantineProvider env="test" theme={{ components: { Accordion: { defaultProps: { keepMountedMode: 'display-none' } } } }}>
      <Harness />
    </MantineProvider>,
  );
  return { latest, container };
}

const field = (container: HTMLElement, path: string) => container.querySelector<HTMLInputElement>(`[data-path="${path}"]`)!;

describe('the form', () => {
  test('has a field for every setting in the format', () => {
    const everything: string[] = [];
    const walk = (schema: JsonSchema, path: string[]) => {
      const choices = [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])];
      choices.forEach((choice) => walk(choice, path));
      Object.entries(schema.properties ?? {}).forEach(([name, child]) => walk(child, [...path, name]));
      if (schema.items) {
        walk(schema.items, [...path, '*']);
      }
      if (typeof schema.additionalProperties === 'object') {
        walk(schema.additionalProperties, [...path, '*']);
      }
      if (choices.length === 0 && !schema.properties && !schema.items && typeof schema.additionalProperties !== 'object') {
        everything.push(path.join('.'));
      }
    };
    walk(chartJsonSchema() as JsonSchema, []);

    const number = { type: 'number' } as const;
    const formats = [number, { type: 'currency', currency: 'USD' }, { type: 'percent' }] as const;
    const configs: ChartConfig[] = [
      ...formats.map((format): ChartConfig => ({
        ...twoAxes,
        title: { text: 'A' },
        colors: ['red'],
        x: { column: 'week', format },
        y: [{ id: 'money', format }, { id: 'rate' }],
        series: [
          { type: 'bar', column: 'revenue', labels: { show: true, format } },
          { type: 'line', column: 'revenue', splitBy: { column: 'quarter' } },
        ],
      })),
      { ...base, x: { column: 'week', format: { type: 'date', pattern: 'YYYY' } } },
      ...formats.map((format): ChartConfig => ({
        version: 1,
        type: 'pie',
        title: { text: 'A' },
        colors: ['red'],
        slices: { column: 'quarter' },
        value: { column: 'revenue', format },
      })),
    ];
    const shown = new Set(
      configs.flatMap((config) => {
        const { container } = show(config);
        return [...container.querySelectorAll('[data-path]')].map((item) =>
          item.getAttribute('data-path')!.replace(/\.(names|colors)\.Q\d$/, '.$1.*'),
        );
      }),
    );

    // The version is fixed, and the form looks after axis IDs by itself.
    const managed = ['version', 'y.*.id'];
    expect(everything.length).toBeGreaterThan(40);
    expect(everything.filter((path) => !shown.has(path) && !managed.includes(path))).toEqual([]);
  });

  test('changes the config, and removes settings at their default', () => {
    const { latest, container } = show(base);
    fireEvent.change(field(container, 'title.text'), { target: { value: 'Sales' } });
    expect(latest.config.title).toEqual({ text: 'Sales' });
    fireEvent.click(field(container, 'zoom'));
    expect(latest.config.zoom).toBe(true);
    fireEvent.click(field(container, 'zoom'));
    expect(latest.config).not.toHaveProperty('zoom');
  });

  test('shows the fields that fit the chart type', () => {
    const { latest, container } = show(base);
    expect(field(container, 'series.*.line.curve')).toBeNull();
    fireEvent.click(within(field(container, 'series.*.type')).getByLabelText('Line'));
    expect(latest.config.series[0]!.type).toBe('line');
    expect(field(container, 'series.*.line.curve')).not.toBeNull();
    expect(field(container, 'series.*.bar.width')).toBeNull();
  });

  test('starts custom colors from the default ones', () => {
    const { latest, container } = show(base);
    expect(field(container, 'colors.*')).toBeNull();
    fireEvent.click(screen.getByLabelText('Custom'));
    expect(latest.config.colors).toEqual(chartThemes.light.palette);
    expect(container.querySelectorAll('[data-path="colors.*"]')).toHaveLength(8);
    fireEvent.click(screen.getByLabelText('Default'));
    expect(latest.config).toEqual(base);
  });

  test('switches the type of chart, keeping what carries over', () => {
    const { latest } = show({ ...base, title: { text: 'Sales' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'Chart type' }));
    fireEvent.click(screen.getByRole('option', { name: 'Pie' }));
    expect(latest.config).toEqual({
      version: 1,
      type: 'pie',
      title: { text: 'Sales' },
      slices: { column: 'week' },
      value: { column: 'revenue' },
    });
    expect(validateConfig(latest.config).ok).toBe(true);
    fireEvent.click(screen.getByRole('combobox', { name: 'Chart type' }));
    fireEvent.click(screen.getByRole('option', { name: 'Bar and line' }));
    expect(latest.config).toEqual({ ...base, title: { text: 'Sales' } });
  });

  test('shows a problem at its field, and recovers', () => {
    const { container } = show({ ...base, referenceLines: [{ value: 5 }] });
    const value = field(container, 'referenceLines.*.value');
    fireEvent.change(value, { target: { value: '' } });
    expect(screen.getByText('"value" is required.')).toBeTruthy();
    fireEvent.change(value, { target: { value: '7' } });
    expect(screen.queryByText('"value" is required.')).toBeNull();
  });
});
