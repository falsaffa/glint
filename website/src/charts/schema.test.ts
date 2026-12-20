import { expect, test } from 'vitest';

import { chartJsonSchema } from './config';

// `make generate` runs this with --update, which rewrites the file.
test('the published JSON Schema is up to date', async () => {
  const schema = `${JSON.stringify(chartJsonSchema(), null, 2)}\n`;
  await expect(schema).toMatchFileSnapshot('../../../schemas/chart-config.v1.json');
});
