import { expect, test } from 'vitest';

import { age, duration, moment } from './keeping';

test('durations use the largest unit that fits exactly', () => {
  expect([1, 15, 60, 90, 360, 1440].map(duration)).toEqual(['1 minute', '15 minutes', '1 hour', '90 minutes', '6 hours', '24 hours']);
});

test('ages count whole minutes, hours, and days, and are never in the future', () => {
  const now = new Date(2026, 11, 25, 14, 30).getTime();
  const ago = (minutes: number) => age(now - minutes * 60_000, now);
  expect([-5, 0, 0.9, 1, 12.5, 59, 60, 150, 1440, 2 * 1440].map(ago)).toEqual([
    'just now', 'just now', 'just now', '1 minute ago', '12 minutes ago', '59 minutes ago',
    '1 hour ago', '2 hours ago', '1 day ago', '2 days ago',
  ]);
});

test('a moment has its date unless it’s today', () => {
  const now = new Date(2026, 11, 25, 0, 10).getTime();
  expect(moment(now - 5 * 60_000, now)).not.toContain('25');
  expect(moment(now - 20 * 60_000, now)).toContain('24');
});
