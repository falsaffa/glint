import { expect, test } from 'vitest';

import type { ChartDraft } from '../../charts/draft';
import { canonicalJson, configKey } from './changes';

const draft = (json: string) => ({ json }) as ChartDraft;

test('equal configs give equal keys, whatever their spacing and order', () => {
  expect(canonicalJson({ b: 1, a: { d: [2, { f: 1, e: 0 }], c: null } })).toBe(
    '{"a":{"c":null,"d":[2,{"e":0,"f":1}]},"b":1}',
  );
  expect(configKey(draft('{"version": 1, "type": "pie"}'))).toBe(
    configKey(draft('{\n  "type": "pie",\n  "version": 1\n}')),
  );
  expect(configKey(draft('{"version": 1, "type": "pie"}'))).not.toBe(
    configKey(draft('{"version": 1, "type": "series"}')),
  );
});

test('broken JSON counts as itself', () => {
  expect(configKey(draft('{"version":'))).toBe(configKey(draft('{"version":')));
  expect(configKey(draft('{"version":'))).not.toBe(configKey(draft('{"version": 1}')));
});
