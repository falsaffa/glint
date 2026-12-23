import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';

import { verdictOf } from './abTestWords';
import { AbTestChart } from './AbTestChart';
import { compileGroupFunnel, compileSteps } from './compile';
import { abTestKinds, needsMargin, type AbTestChartConfig, type AbTestKind } from './config';
import { resolveChart, type ChartData, type ResolvedAbTest } from './resolve';
import { buttonTest, checkoutTest, earlyCheckoutTest, supplierTest } from './samples/data';
import { chartThemes } from './theme';
import { abTestTooltipContent } from './tooltip';
import { formatPath, validateConfig } from './validate';

const checkout: AbTestChartConfig = {
  version: 1,
  type: 'ab-test',
  groups: { column: 'variant' },
  steps: [{ column: 'visited' }, { column: 'added_to_cart' }, { column: 'started_checkout' }, { column: 'paid' }],
};
const simple: AbTestChartConfig = {
  version: 1,
  type: 'ab-test',
  groups: { column: 'group' },
  steps: [{ column: 'users' }, { column: 'bought' }],
};
const groups = (...rows: (string | null)[][]): ChartData => ({
  columns: [
    { name: 'group', type: 'text' },
    { name: 'users', type: 'int8' },
    { name: 'bought', type: 'int8' },
  ],
  rows,
});

function resolved(config: AbTestChartConfig, data: ChartData): ResolvedAbTest {
  const chart = resolveChart(config, data);
  if (!chart.ok) {
    throw new Error(chart.problems.map(({ message }) => message).join(' '));
  }
  return chart.value as ResolvedAbTest;
}

/** What each variant's result says. */
const results = (config: AbTestChartConfig, data: ChartData) => {
  const chart = resolved(config, data);
  return chart.groups.slice(1).map((group) => verdictOf(chart, group)!);
};
const lines = (config: AbTestChartConfig, data: ChartData) =>
  results(config, data).map(({ mark, line, users }) => [mark, line, users].filter(Boolean).join(': '));

describe('the groups of an A/B test', () => {
  const named = (...names: string[]) => resolved(simple, groups(...names.map((name) => [name, '100', '10']))).groups.map(({ name }) => name);

  test('start with control, found by its name, or else the first', () => {
    expect(named('Blue', 'CONTROL', 'Green')).toEqual(['CONTROL', 'Blue', 'Green']);
    expect(named('C', 'B', 'A')).toEqual(['A', 'C', 'B']);
    expect(named('a', 'baseline')).toEqual(['baseline', 'a']);
    expect(named('Blue', 'Green')).toEqual(['Blue', 'Green']);
    const chosen = { ...simple, groups: { column: 'group', control: 'Green', names: { Green: 'Old' } } };
    expect(resolved(chosen, groups(['Control', '9', '1'], ['Green', '9', '1'])).groups[0]).toMatchObject({ name: 'Old', result: null });
  });

  test('reach the last step, or another goal', () => {
    expect(resolved(checkout, checkoutTest).goal).toBe(3);
    const cart = resolved({ ...checkout, goal: 'added_to_cart' }, checkoutTest);
    expect(cart.goal).toBe(1);
    expect(verdictOf(cart, cart.groups[1]!)!.details[0]![1]).toBe('37.0% of 6,184');
  });

  test('get enough digits to tell small rates apart', () => {
    expect(resolved(checkout, checkoutTest).decimals).toBe(1);
    expect(resolved(simple, groups(['A', '100000', '41'], ['B', '100000', '52'])).decimals).toBe(2);
    expect(resolved(simple, groups(['A', '100000', '99980'], ['B', '100000', '99970'])).decimals).toBe(2);
    // These differ significantly, though both are 10.0%.
    expect(resolved(simple, groups(['A', '90000000', '9000000'], ['B', '90000000', '9030000'])).decimals).toBe(2);
  });

  test.each([
    ['two rows for one group', groups(['A', '9', '1'], ['A', '9', '2']), 'groups.column', 'GROUP BY'],
    ['one group', groups(['A', '9', '1']), 'groups.column', 'at least two'],
    ['too many groups', groups(...Array.from({ length: 10 }, (_, i) => [String(i), '9', '1'])), 'groups.column', 'at most 9'],
    ['a missing count', groups(['A', '9', '1'], ['B', '9', null]), 'steps[1].column', 'is empty for "B"'],
    ['a negative count', groups(['A', '9', '1'], ['B', '9', '-2']), 'steps[1].column', 'is "-2" for "B"'],
    ['a share of a person', groups(['A', '9.5', '1'], ['B', '9', '2']), 'steps[0].column', 'is "9.5" for "A"'],
    ['more buyers than people', groups(['A', '9', '1'], ['B', '9', '12']), 'steps[1].column', 'count(DISTINCT'],
    ['no rows', groups(), '', 'no rows'],
  ])('explain %s', (_name, data, path, message) => {
    const chart = resolveChart(simple, data);
    expect(chart.ok ? [] : chart.problems.map((problem) => [formatPath(problem.path), problem.message])).toEqual([
      [path, expect.stringContaining(message)],
    ]);
  });

  test('explain a control that is not there', () => {
    const chart = resolveChart({ ...simple, groups: { column: 'group', control: 'Old' } }, groups(['A', '9', '1'], ['B', '9', '1']));
    expect(chart.ok || chart.problems).toEqual([
      { path: ['groups', 'control'], message: 'The result has no group named "Old". It has: A, B.' },
    ]);
  });
});

describe('results in words', () => {
  test('say in one short line whether a difference is significant', () => {
    expect(lines(checkout, checkoutTest)).toEqual(['higher: +20% is significant', 'unclear: +6% isn’t significant yet: 40,000 more users each']);
    expect(lines(checkout, earlyCheckoutTest)).toEqual([
      'unclear: +17% isn’t significant yet: 4,800 more users each',
      'unclear: +5% isn’t significant yet: 67,000 more users each',
    ]);
    const button = { ...simple, groups: { column: 'button' }, steps: [{ column: 'saw_the_page' }, { column: 'signed_up' }] };
    expect(lines(button, buttonTest)).toEqual(['lower: −13% is significant']);
  });

  const winner = groups(['A', '6210', '652'], ['B', '6184', '779']);
  const loser = groups(['A', '6184', '779'], ['B', '6210', '652']);
  const unclear = groups(['A', '621', '65'], ['B', '624', '67']);
  const alike = groups(['A', '91200', '84630'], ['B', '90870', '84320']);
  test.each<[AbTestKind, ChartData, RegExp]>([
    ['higher', winner, /^higher: \+20% is significant$/],
    ['higher', loser, /^lower: Lower, not higher$/],
    ['higher', unclear, /^unclear: \+3% isn’t significant yet: .* more users each$/],
    ['lower', loser, /^lower: −17% is significant$/],
    ['lower', winner, /^higher: Higher, not lower$/],
    ['lower', unclear, /^unclear: \+3% isn’t significant$/],
    ['higher-by', winner, /^higher: Higher by 1\+ points$/],
    ['higher-by', loser, /^unclear: Not 1\+ points higher$/],
    ['higher-by', groups(['A', '6210', '652'], ['B', '6184', '735']), /^unclear: Not 1\+ points higher yet: .* more users each$/],
    ['lower-by', loser, /^lower: Lower by 1\+ points$/],
    ['lower-by', winner, /^unclear: Not 1\+ points lower$/],
    ['not-lower', winner, /^within: Not lower by 1\+ points$/],
    ['not-lower', loser, /^lower: Lower by 1\+ points$/],
    ['not-lower', unclear, /^unclear: Could be 1\+ points lower: .* more users each$/],
    ['not-higher', loser, /^within: Not higher by 1\+ points$/],
    ['not-higher', winner, /^higher: Higher by 1\+ points$/],
    ['not-higher', unclear, /^unclear: Could be 1\+ points higher: .* more users each$/],
    ['same', alike, /^within: The same$/],
    ['same', loser, /^lower: Lower, not the same$/],
    ['same', winner, /^higher: Higher, not the same$/],
    ['same', unclear, /^unclear: Could differ: .* more users each$/],
  ])('for "%s"', (show, data, expected) => {
    const margin = needsMargin(show) ? { margin: 1 } : {};
    expect(lines({ ...simple, test: { show, ...margin } }, data)[0]).toMatch(expected);
  });

  test('never say that a result is good or bad', () => {
    const said = abTestKinds.flatMap((show) =>
      [winner, loser, unclear, alike].flatMap((data) =>
        results({ ...simple, test: { show, ...(needsMargin(show) ? { margin: 1 } : {}) } }, data),
      ),
    );
    expect(said).toHaveLength(abTestKinds.length * 4);
    expect(JSON.stringify(said)).not.toMatch(/good|bad|better|worse|best|win|los[et]|success|fail|improv/i);
  });

  test('never call too little data, or the same rate, no difference', () => {
    expect(lines(simple, groups(['A', '40', '3'], ['B', '40', '6']))).toEqual(['unclear: Too few to test']);
    expect(lines(simple, groups(['A', '40', '3'], ['B', '0', '0']))).toEqual(['unclear: Too few to test']);
    expect(lines(simple, groups(['A', '900', '90'], ['B', '900', '90']))).toEqual(['unclear: 0% isn’t significant']);
  });

  test('use points when control has none to compare with', () => {
    expect(lines(simple, groups(['A', '5000', '0'], ['B', '5000', '60']))).toEqual(['higher: +1.2 points is significant']);
  });

  test('write very many users in words', () => {
    expect(lines(simple, groups(['A', '1210', '142'], ['B', '1184', '139']))[0]).toMatch(/: 880 million more users each$/);
  });

  test('ask for users in each group when the groups differ in size', () => {
    const [line] = lines(simple, groups(['A', '20000', '2000'], ['B', '2000', '215']));
    expect(line).toMatch(/: [\d,]+ more users, and [\d,]+ in control$/);
  });

  test('change with every setting of the test', () => {
    const early = (settings: AbTestChartConfig['test']) => results({ ...checkout, test: settings }, earlyCheckoutTest)[0]!;
    const users = (settings: AbTestChartConfig['test']) => Number(early(settings).users!.replace(/\D/g, ''));
    expect(early({ show: 'higher', confidence: 90, correct: false }).line).toBe('+17% is significant');
    expect(users({ confidence: 99 })).toBeGreaterThan(users({}));
    expect(users({ power: 90 })).toBeGreaterThan(users({}));
    expect(users({ correct: false })).toBeLessThan(users({}));
    expect(users({ detect: 1 })).toBeGreaterThan(users({ detect: 3 }));
  });

  test('keep the rest in the details', () => {
    const { details, note } = results({ ...checkout, test: { detect: 1 } }, checkoutTest)[1]!;
    expect(details).toEqual([
      ['Express pay', '11.1% of 6,235'],
      ['Control', '10.5% of 6,210'],
      ['Difference', '+0.6 points (+6%)'],
      ['Likely range', '−0.6 to +1.9 points'],
      ['Confidence', '95%, two-sided'],
      ['Corrected for', '2 variants'],
      ['Users needed', '80% chance to detect +1.0 points'],
    ]);
    expect(note).toMatch(/^Decide how many users/);
    const supplier: AbTestChartConfig = {
      ...simple,
      groups: { column: 'supplier' },
      steps: [{ column: 'orders' }, { column: 'kept' }],
      test: { show: 'not-lower', margin: 1 },
    };
    expect(results(supplier, supplierTest)[0]!.details.slice(3)).toEqual([
      ['Likely range', '−0.8 points or more'],
      ['Confidence', '95%, one-sided'],
      ['Margin', '1 point'],
    ]);
  });
});

describe('the config of an A/B test', () => {
  const problems = (config: unknown) => {
    const checked = validateConfig(config);
    return checked.ok ? [] : checked.problems.map(({ path, message }) => `${formatPath(path)}: ${message}`);
  };

  test.each([
    ['one step', { steps: [{ column: 'users' }] }, 'steps: An A/B test needs two steps'],
    ['a repeated step', { steps: [{ column: 'a' }, { column: 'a' }] }, 'steps[1].column: "a" is already a step.'],
    ['a goal that is not a step', { goal: 'paid' }, 'goal: The goal must be one of the steps after the first.'],
    ['everyone as the goal', { goal: 'users' }, 'goal: The goal must be one of the steps after the first.'],
    ['a missing margin', { test: { show: 'same' } }, 'test.margin: This kind of test needs a margin'],
    ['a margin of nothing', { test: { show: 'same', margin: 0 } }, 'test.margin: '],
    ['a margin with nothing to use it', { test: { margin: 1 } }, 'test.margin: A margin only works when'],
    ['a difference with nothing to use it', { test: { show: 'same', margin: 1, detect: 1 } }, 'test.detect: "same" works out'],
    ['100% confidence', { test: { confidence: 100 } }, 'test.confidence: '],
    ['an odd chance of detecting it', { test: { power: 85 } }, 'test.power: Use 80, 90.'],
  ])('rejects %s', (_name, change, message) => {
    expect(problems({ ...simple, ...change })).toEqual([expect.stringContaining(message)]);
  });
});

describe('drawing an A/B test', () => {
  interface Bars {
    xAxis: { data: { value: string }[] };
    series: { itemStyle: { color: string }; data: { value: number; label: { show: boolean; formatter: () => string } }[] }[];
  }
  const { light } = chartThemes;
  const labels = ({ series }: Bars) => series.map(({ data }) => data.map(({ label }) => (label.show ? label.formatter() : null)));

  test('has groups side by side at each step, with a mark only at the goal', () => {
    const bars = compileSteps(resolved(checkout, checkoutTest), light, 900) as unknown as Bars;
    expect(bars.xAxis.data.map(({ value }) => value)).toEqual(['visited', 'added_to_cart', 'started_checkout', 'paid']);
    expect(bars.series.map(({ itemStyle }) => itemStyle.color)).toEqual([light.extra, light.palette[0], light.palette[1]]);
    expect(labels(bars)).toEqual([
      [null, '35.0%', '18.0%', '10.5%'],
      [null, '37.0%', '21.0%', '↑\n12.6%'],
      [null, '35.4%', '18.8%', '11.1%'],
    ]);
  });

  test('keeps the mark when there is no room for the rates', () => {
    const bars = compileSteps(resolved(checkout, checkoutTest), light, 300) as unknown as Bars;
    expect(labels(bars)[1]).toEqual([null, '', '', '↑']);
  });

  test('leaves out the step that everyone is at when there are only two', () => {
    const bars = compileSteps(resolved(simple, groups(['A', '100', '10'], ['B', '0', '0'])), light, 900) as unknown as Bars;
    expect(bars.xAxis.data.map(({ value }) => value)).toEqual(['bought']);
    expect(labels(bars)).toEqual([['10.0%'], [null]]);
  });

  test('has a funnel for a group', () => {
    const funnel = compileGroupFunnel(resolved(checkout, checkoutTest), 1, light, 300) as unknown as Bars;
    expect(labels(funnel)).toEqual([
      ['6,184', '2,289  37.0%', '1,301  21.0%', '779  12.6%'],
      ['visited', 'added_to_cart', 'started_checkout', 'paid'],
    ]);
    expect(funnel.series[1]!.itemStyle.color).toBe(light.palette[0]);
  });

  test('takes colors from the config, by name too', () => {
    const colored = { ...checkout, groups: { column: 'variant', colors: { Control: 'negative', 'One page': 'teal' } } };
    const bars = compileSteps(resolved(colored, checkoutTest), light, 900) as unknown as Bars;
    expect(bars.series.map(({ itemStyle }) => itemStyle.color)).toEqual([light.negative, 'teal', light.palette[1]]);
  });

  test('writes names as text in the tooltip', () => {
    const chart = resolved(simple, groups(['<b>A</b>', '100', '10'], ['B', '100', '20']));
    const content = abTestTooltipContent(chart, ['red', 'blue'], light, 1, null) as HTMLElement;
    expect(content.querySelector('b')).toBeNull();
    expect(content.textContent).toContain('10.0%<b>A</b>10 of 100');
    expect((abTestTooltipContent(chart, ['red', 'blue'], light, 1, 1) as HTMLElement).textContent).toBe('bought20.0%B20 of 100');
    expect(abTestTooltipContent(chart, ['red', 'blue'], light, undefined, null)).toBe('');
  });
});

describe('the results of an A/B test', () => {
  const show = (config: AbTestChartConfig, data: ChartData) =>
    render(
      <MantineProvider env="test">
        <AbTestChart chart={resolved(config, data)} />
      </MantineProvider>,
    );

  test('are text and named marks, with the details on keyboard focus', async () => {
    show({ ...checkout, layout: 'numbers', title: { text: 'New checkout' } }, checkoutTest);
    const chart = screen.getByRole('figure', { name: 'New checkout. An A/B test of 3 groups.' });
    expect(within(chart).getByText('10.5%')).toBeTruthy();
    const [first, second, ...others] = within(chart).getAllByRole('button');
    expect(others).toEqual([]);
    expect(within(first!).getByRole('img', { name: 'Higher' })).toBeTruthy();
    expect(within(second!).getByRole('img', { name: 'Not certain' })).toBeTruthy();
    expect(second!.textContent).toBe('+6% isn’t significant yet40,000 more users each');
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(second!);
    expect((await screen.findByRole('tooltip')).textContent).toContain('−0.6 to +1.9 points');
  });

  test('say which group is control when its name does not', () => {
    show({ ...simple, layout: 'numbers' }, groups(['Blue', '100', '10'], ['Green', '0', '0']));
    expect(screen.getByText('Control')).toBeTruthy();
    expect(screen.getByText('–')).toBeTruthy();
  });

  test('leave the details out when tooltips are off', () => {
    show({ ...checkout, layout: 'numbers', tooltip: { show: false } }, checkoutTest);
    fireEvent.focus(screen.getAllByRole('button')[0]!);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});
