import dayjs from 'dayjs';
import advancedFormat from 'dayjs/plugin/advancedFormat';
import quarterOfYear from 'dayjs/plugin/quarterOfYear';
import utc from 'dayjs/plugin/utc';

import type { ValueFormat } from './config';

dayjs.extend(utc);
dayjs.extend(quarterOfYear);
dayjs.extend(advancedFormat);

const numberPattern = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** Reads a number as Postgres prints it, or returns null if it isn't one. */
export function parseNumber(text: string): number | null {
  return numberPattern.test(text) ? Number(text) : null;
}

const timePattern = /^(\d{4,6})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,6}))?)?)?(?:Z|[+-]\d\d(?::?\d\d){0,2})?$/;

/**
 * Reads a date or timestamp as Postgres prints it, or returns null. The result
 * stands for the clock time that Postgres showed: the offset is left out on
 * purpose, so that charts never shift times to another zone.
 */
export function parseTime(text: string): number | null {
  const match = timePattern.exec(text);
  if (!match) {
    return null;
  }
  const [, year, month, day, hour = '0', minute = '0', second = '0', fraction = '0'] = match;
  return Date.UTC(+year!, +month! - 1, +day!, +hour, +minute, +second, Number(`0.${fraction}`) * 1000);
}

export function formatTime(time: number, pattern: string): string {
  return dayjs.utc(time).format(pattern);
}

/** Picks a pattern that shows no more detail than the values have. */
export function timePatternFor(times: number[]): string {
  const day = 24 * 60 * 60 * 1000;
  if (times.some((time) => time % day !== 0)) {
    return 'MMM D, YYYY HH:mm';
  }
  return times.length > 1 && times.every((time) => new Date(time).getUTCDate() === 1) ? 'MMM YYYY' : 'MMM D, YYYY';
}

/**
 * Makes a function that writes numbers. It takes either a number, or the text
 * of one, which keeps every digit of values too large for a JavaScript number.
 */
export function numberFormatter(format?: ValueFormat): (value: number | string) => string {
  const digits = (fallback?: number) => {
    const decimals = format?.decimals;
    return decimals === undefined
      ? { maximumFractionDigits: fallback }
      : { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
  };
  const notation = format && 'compact' in format && format.compact ? 'compact' : 'standard';

  let options: Intl.NumberFormatOptions;
  let affixes = { prefix: '', suffix: '' };
  switch (format?.type) {
    case 'currency':
      options = { style: 'currency', currency: format.currency, notation, ...digits() };
      break;
    case 'percent':
      options = { style: 'percent', ...digits(2) };
      break;
    default:
      options = { notation, ...digits(notation === 'compact' ? 1 : 20) };
      affixes = { prefix: format?.prefix ?? '', suffix: format?.suffix ?? '' };
  }
  const intl = new Intl.NumberFormat(undefined, options);
  // Intl reads numeric text exactly. Its types only allow literal strings.
  return (value) => affixes.prefix + intl.format(value as number) + affixes.suffix;
}
