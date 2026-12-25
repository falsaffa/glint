/** The longest that results can be kept, in minutes: a day. The server has the same. */
export const mostMinutes = 24 * 60;

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** How long results are kept, such as "15 minutes" or "6 hours". */
export function duration(minutes: number): string {
  return minutes >= 60 && minutes % 60 === 0 ? count(minutes / 60, 'hour') : count(minutes, 'minute');
}

/** How old results are, such as "12 minutes ago". A computer's clock can be behind the server's, so never less than now. */
export function age(ranAt: number, now: number): string {
  const minutes = Math.floor((now - ranAt) / 60_000);
  if (minutes < 1) {
    return 'just now';
  }
  if (minutes < 60) {
    return `${count(minutes, 'minute')} ago`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours < 24 ? count(hours, 'hour') : count(Math.floor(hours / 24), 'day')} ago`;
}

/** When something ran: its time, with its date unless that's today. */
export function moment(at: number, now: number): string {
  const date = new Date(at);
  const today = date.toDateString() === new Date(now).toDateString();
  return date.toLocaleString(undefined, today ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' });
}
