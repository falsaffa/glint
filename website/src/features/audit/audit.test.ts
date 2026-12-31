import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { expect, test } from 'vitest';

import { AuditEventSchema, AuditKind, AuditTargetKind } from '../../gen/glint/v1/audit_pb';
import { decodeTime } from '../filters/time';
import { browserName } from './browser';
import { dayName, days } from './lines';
import { momentsOf } from './period';

test('browsers go by their names, and anything else by its own description', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)';
  const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
  for (const [description, name] of [
    [`${mac} Chrome/143.0.0.0 Safari/537.36`, 'Chrome on macOS'],
    [`${mac} Version/26.1 Safari/605.1.15`, 'Safari on macOS'],
    [`${windows} AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0`, 'Edge on Windows'],
    [`${windows} Gecko/20100101 Firefox/145.0`, 'Firefox on Windows'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1', 'Chrome on iOS'],
    ['Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', 'Chrome on Android'],
    ['curl/8.7.1', 'curl/8.7.1'],
  ] as const) {
    expect(browserName(description)).toBe(name);
  }
});

test('periods are worked out in the time zone of whoever is looking', () => {
  // A Friday.
  const now = new Date(2026, 11, 25, 14, 30);
  for (const [period, from, to] of [
    ['all', null, null],
    ['this-day', new Date(2026, 11, 25), new Date(2026, 11, 26)],
    ['previous-day', new Date(2026, 11, 24), new Date(2026, 11, 25)],
    ['this-week', new Date(2026, 11, 21), new Date(2026, 11, 28)],
    ['previous-month', new Date(2026, 10, 1), new Date(2026, 11, 1)],
    ['this-quarter', new Date(2026, 9, 1), new Date(2027, 0, 1)],
    ['this-year', new Date(2026, 0, 1), new Date(2027, 0, 1)],
    ['last-7-day', new Date(2026, 11, 18, 14, 30), null],
    ['last-2-week', new Date(2026, 11, 11, 14, 30), null],
    ['[2026-12-01,2026-12-04)', new Date(2026, 11, 1), new Date(2026, 11, 4)],
    // After a day starts with the next, and through a day has all of it.
    ['(2026-12-01,2026-12-04]', new Date(2026, 11, 2), new Date(2026, 11, 5)],
    ['(,2026-12-04)', null, new Date(2026, 11, 4)],
  ] as const) {
    expect(momentsOf(decodeTime(period)!, now), period).toEqual({ from, to });
  }
});

test('counting back to a month too short to have today gives its last day', () => {
  for (const [now, period, from] of [
    [new Date(2026, 11, 31, 14, 30), 'last-3-month', new Date(2026, 8, 30, 14, 30)],
    [new Date(2026, 11, 31, 14, 30), 'last-1-quarter', new Date(2026, 8, 30, 14, 30)],
    [new Date(2026, 11, 31, 14, 30), 'last-2-month', new Date(2026, 9, 31, 14, 30)],
    [new Date(2026, 11, 31, 14, 30), 'last-15-month', new Date(2025, 8, 30, 14, 30)],
    [new Date(2028, 2, 31, 14, 30), 'last-1-month', new Date(2028, 1, 29, 14, 30)],
    [new Date(2028, 1, 29, 14, 30), 'last-1-year', new Date(2027, 1, 28, 14, 30)],
    [new Date(2028, 1, 29, 14, 30), 'last-4-year', new Date(2024, 1, 29, 14, 30)],
  ] as const) {
    expect(momentsOf(decodeTime(period)!, now), `${period} on ${now.toDateString()}`).toEqual({ from, to: null });
  }
});

const noon = new Date(2026, 11, 25, 12).getTime();
let id = 1000;
/** Newest first, so each has a lower ID than the one before. */
const entry = (at: number, query?: { by?: string; for: string; ip?: string }) =>
  create(AuditEventSchema, {
    id: String(id--),
    at: timestampFromMs(at),
    kind: query ? AuditKind.QUERIES : AuditKind.CONTENT,
    actor: { id: query?.by ?? 'ben' },
    ip: query?.ip,
    query: query && { for: { kind: AuditTargetKind.DASHBOARD, id: query.for } },
  });

test('the queries of one visit to a dashboard share a line', () => {
  const sizes = (...events: ReturnType<typeof entry>[]) => days(events).map(({ lines }) => lines.map((line) => line.events.length));
  const shop = { for: 'shop' };
  expect(sizes(entry(noon, shop), entry(noon - 100, shop), entry(noon - 200))).toEqual([[2, 1]]);
  // Even while someone else opens it.
  const cy = { for: 'shop', by: 'cy' };
  expect(sizes(entry(noon, shop), entry(noon, cy), entry(noon, shop), entry(noon, cy))).toEqual([[2, 2]]);
  // But never from two places, for two dashboards, or from two visits.
  expect(sizes(entry(noon, shop), entry(noon, { ...shop, ip: '203.0.113.9' }))).toEqual([[1, 1]]);
  expect(sizes(entry(noon, shop), entry(noon, { for: 'other' }))).toEqual([[1, 1]]);
  expect(sizes(entry(noon, shop), entry(noon - 120_000, shop))).toEqual([[1, 1]]);
  // Queries on the Query page aren't for anything, so each has its own.
  expect(sizes(entry(noon, { for: '' }), entry(noon, { for: '' }))).toEqual([[1, 1]]);
  expect(sizes(entry(noon), entry(noon - 13 * 3_600_000))).toEqual([[1], [1]]);
});

test('days go by their names', () => {
  expect(dayName(new Date(2026, 11, 25).getTime(), noon)).toBe('Today');
  expect(dayName(new Date(2026, 11, 24).getTime(), noon)).toBe('Yesterday');
  expect(dayName(new Date(2026, 11, 21).getTime(), noon)).toBe('Monday, December 21');
  expect(dayName(new Date(2025, 11, 21).getTime(), noon)).toBe('Sunday, December 21, 2025');
});
