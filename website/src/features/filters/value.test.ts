import { expect, test } from 'vitest';

import { decodeChoice, describeChoice, encodeChoice, fits, type FilterChoice } from './value';

const examples: [FilterChoice, string, string][] = [
  [
    { kind: 'date', time: { kind: 'relative', relative: 'last', count: 30, unit: 'day' } },
    'last-30-day',
    'Last 30 days',
  ],
  [{ kind: 'any' }, 'any', 'Any'],
  [{ kind: 'boolean', value: false }, 'false', 'False'],
  [{ kind: 'grain', unit: 'week' }, 'by-week', 'Week'],
  [{ kind: 'grain', unit: 'quarter' }, 'by-quarter', 'Quarter'],
  [{ kind: 'grain', unit: 'second' }, 'by-second', 'Second'],
  [
    { kind: 'text', values: ['paid', 'a, "b"', 'c', 'd'], negated: false },
    'in:["paid","a, \\"b\\"","c","d"]',
    'paid, a, "b", c +1',
  ],
  [{ kind: 'text', values: ['paid'], negated: true }, 'not-in:["paid"]', 'Not paid'],
  [{ kind: 'number', from: { value: '5', inclusive: true }, to: { value: '5', inclusive: true } }, 'n:[5,5]', '= 5'],
  [
    { kind: 'number', from: { value: '-1.5', inclusive: true }, to: { value: '10', inclusive: true } },
    'n:[-1.5,10]',
    '-1.5 to 10',
  ],
  [{ kind: 'number', from: { value: '10', inclusive: false }, to: null }, 'n:(10,)', '> 10'],
  [{ kind: 'number', from: null, to: { value: '10', inclusive: true } }, 'n:(,10]', '≤ 10'],
];

test.each(examples)('%j is written as %s and described as %s', (choice, text, words) => {
  expect(encodeChoice(choice)).toBe(text);
  expect(decodeChoice(text)).toEqual(choice);
  expect(describeChoice(choice)).toBe(words);
});

test('values that aren’t values are ignored', () => {
  for (const text of ['in:[]', 'in:[1]', 'in:nope', 'n:(,)', 'n:[abc,1]', 'n:[1;DROP,2]', 'maybe', '', 'by-', 'by-decade']) {
    expect(decodeChoice(text)).toBeNull();
  }
});

test('any fits every kind but dates, which have All time', () => {
  expect(fits({ kind: 'any' }, 'text')).toBe(true);
  expect(fits({ kind: 'any' }, 'date')).toBe(false);
  expect(fits({ kind: 'boolean', value: true }, 'number')).toBe(false);
});

test('a time grain takes only a unit, never any', () => {
  expect(fits({ kind: 'grain', unit: 'day' }, 'grain')).toBe(true);
  expect(fits({ kind: 'any' }, 'grain')).toBe(false);
  expect(fits({ kind: 'grain', unit: 'day' }, 'date')).toBe(false);
});
