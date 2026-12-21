import { decodeChoice, encodeChoice, type FilterChoice } from './value';

const prefix = 'f.';

/** Reads filter values from a page's query string, such as ?f.abc=last-30-day. */
export function valuesFromSearch(search: string): Record<string, FilterChoice> {
  const values: Record<string, FilterChoice> = {};
  for (const [key, text] of new URLSearchParams(search)) {
    const value = key.startsWith(prefix) ? decodeChoice(text) : null;
    if (value) {
      values[key.slice(prefix.length)] = value;
    }
  }
  return values;
}

/**
 * Puts filter values in the address without a new history entry or a
 * navigation, which would open the chart again.
 */
export function writeValuesToAddress(values: Record<string, FilterChoice>) {
  const url = new URL(window.location.href);
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith(prefix)) {
      url.searchParams.delete(key);
    }
  }
  for (const [id, value] of Object.entries(values)) {
    url.searchParams.set(prefix + id, encodeChoice(value));
  }
  if (url.href !== window.location.href) {
    // Keeps the router's own state for this entry.
    window.history.replaceState(window.history.state, '', url);
  }
}
