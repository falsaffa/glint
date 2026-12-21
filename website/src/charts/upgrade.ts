/*
 * Saved charts keep the config version they were saved with. Opening one
 * upgrades its config here, one version at a time, to the latest. Saving then
 * stores the latest version.
 *
 * A released version never changes in a way that breaks configs written for
 * it. A change that would gets the next version and an upgrade below, and the
 * old version's schema stays in `schemas/`. See docs/specs/004-saved-charts.md.
 */

/** The newest config version. The server's `charts.LatestConfigVersion` must match. */
export const latestVersion = 1;

type Config = Record<string, unknown>;

/** `upgrades[n]` turns a version n config into version n + 1. It may assume nothing else about its input. */
export const upgrades: Record<number, (config: Config) => Config> = {};

export type Upgraded = { ok: true; value: Config; from: number } | { ok: false; message: string };

export function upgradeConfig(value: unknown): Upgraded {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, message: 'The chart config isn’t a JSON object.' };
  }
  const from = (value as Config).version;
  if (typeof from !== 'number' || !Number.isInteger(from) || from < 1) {
    return { ok: false, message: 'The chart config has no version.' };
  }
  if (from > latestVersion) {
    return {
      ok: false,
      message: 'This chart was saved by a newer release of Glint. Reload the page to get the newest release.',
    };
  }
  let config = value as Config;
  for (let version = from; version < latestVersion; version++) {
    const upgrade = upgrades[version];
    if (!upgrade) {
      return { ok: false, message: `Glint can’t upgrade a chart from version ${version}.` };
    }
    config = { ...upgrade(config), version: version + 1 };
  }
  return { ok: true, value: config, from };
}
