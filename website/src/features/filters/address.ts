import { decodeTime, encodeTime, type TimeValue } from './time';

const prefix = 'f.';

/** Reads filter periods from a page's query string, such as ?f.abc=last-30-day. */
export function valuesFromSearch(search: string): Record<string, TimeValue> {
  const values: Record<string, TimeValue> = {};
  for (const [key, text] of new URLSearchParams(search)) {
    const value = key.startsWith(prefix) ? decodeTime(text) : null;
    if (value) {
      values[key.slice(prefix.length)] = value;
    }
  }
  return values;
}

/**
 * Puts filter periods in the address without a new history entry or a
 * navigation, which would open the chart again.
 */
export function writeValuesToAddress(values: Record<string, TimeValue>) {
  const url = new URL(window.location.href);
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith(prefix)) {
      url.searchParams.delete(key);
    }
  }
  for (const [id, value] of Object.entries(values)) {
    url.searchParams.set(prefix + id, encodeTime(value));
  }
  if (url.href !== window.location.href) {
    // Keeps the router's own state for this entry.
    window.history.replaceState(window.history.state, '', url);
  }
}
