import { expect, test } from 'vitest';

import { upgradeConfig, upgrades, latestVersion } from './upgrade';
import { validateConfig } from './validate';

const fixtures = import.meta.glob<{ default: unknown }>('./fixtures/v*/*.json', { eager: true });

test('there are example configs for every version', () => {
  for (let version = 1; version <= latestVersion; version++) {
    expect(Object.keys(fixtures).some((path) => path.startsWith(`./fixtures/v${version}/`))).toBe(true);
  }
});

test.each(Object.entries(fixtures))('%s still opens as the latest version', (path, { default: config }) => {
  const upgraded = upgradeConfig(structuredClone(config));
  expect(upgraded.ok).toBe(true);
  if (upgraded.ok) {
    expect(upgraded.value.version).toBe(latestVersion);
    expect(upgraded.from).toBe(Number(path.match(/\/v(\d+)\//)![1]));
    expect(validateConfig(upgraded.value)).toMatchObject({ ok: true });
  }
});

test('every version but the latest has an upgrade', () => {
  for (let version = 1; version < latestVersion; version++) {
    expect(upgrades[version]).toBeTypeOf('function');
  }
  expect(upgrades[latestVersion]).toBeUndefined();
});

test('the format is the latest version', () => {
  const config = { version: latestVersion, type: 'pie', slices: { column: 'a' }, value: { column: 'b' } };
  expect(validateConfig(config)).toMatchObject({ ok: true });
  expect(validateConfig({ ...config, version: latestVersion + 1 })).toMatchObject({ ok: false });
});

test('refuses what it can’t upgrade', () => {
  expect(upgradeConfig([])).toMatchObject({ ok: false });
  expect(upgradeConfig(null)).toMatchObject({ ok: false });
  expect(upgradeConfig({ type: 'pie' })).toMatchObject({ ok: false, message: 'The chart config has no version.' });
  expect(upgradeConfig({ version: 1.5 })).toMatchObject({ ok: false });
  expect(upgradeConfig({ version: latestVersion + 1 })).toMatchObject({ ok: false, message: /newer release/ });
});
