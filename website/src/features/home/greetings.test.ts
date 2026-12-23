import { expect, test } from 'vitest';

import { greeting, sayings, timeOfDay } from './greetings';

const at = (hour: number, minute = 0) => timeOfDay(new Date(2026, 11, 23, hour, minute));

test.each([
  [0, 'night'],
  [4, 'night'],
  [5, 'morning'],
  [11, 'morning'],
  [12, 'noon'],
  [13, 'noon'],
  [14, 'afternoon'],
  [17, 'afternoon'],
  [18, 'evening'],
  [21, 'evening'],
  [22, 'night'],
  [23, 'night'],
])('%i:59 is still %s', (hour, time) => {
  expect(at(hour)).toBe(time);
  expect(at(hour, 59)).toBe(time);
});

test('greets people by their first name, if it’s known', () => {
  expect(greeting('morning', 'Ada Lovelace')).toBe('Good morning, Ada');
  expect(greeting('noon', ' Ada ')).toBe('Good afternoon, Ada');
  expect(greeting('evening', '')).toBe('Good evening');
  expect(greeting('evening', 'ada@example.com')).toBe('Good evening');
  // "Good night" would be goodbye.
  expect(greeting('night', 'Ada')).toBe('Hello, Ada');
});

test('has 5 to 10 different things to say at each time of day', () => {
  const all = Object.values(sayings);
  for (const some of all) {
    expect(some.length).toBeGreaterThanOrEqual(5);
    expect(some.length).toBeLessThanOrEqual(10);
  }
  expect(new Set(all.flat()).size).toBe(all.flat().length);
});
