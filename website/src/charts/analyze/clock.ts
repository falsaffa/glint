/**
 * The hour it is now on a time zone's clock, such as "2026-12-23T14:00". It
 * tells the analysis which hour, day, week, or month isn't over. Without a zone
 * that the browser knows, it's the browser's own.
 */
export function hourNow(timeZone?: string, now = new Date()): string {
  let format: Intl.DateTimeFormat;
  const parts = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' } as const;
  try {
    format = new Intl.DateTimeFormat('en-US', { ...parts, timeZone });
  } catch {
    format = new Intl.DateTimeFormat('en-US', parts);
  }
  const part = Object.fromEntries(format.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${part.year}-${part.month}-${part.day}T${part.hour}:00`;
}
