import { z } from 'zod';

import { chartConfigSchema, type ChartConfig } from './config';

/** Something that stops a chart from being drawn. */
export interface Problem {
  /** Where it is in the config. Empty if it concerns the whole chart. */
  path: (string | number)[];
  message: string;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; problems: Problem[] };

/** Step 1: checks a value against the config format. */
export function validateConfig(value: unknown): Checked<ChartConfig> {
  const result = chartConfigSchema.safeParse(value);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  return { ok: false, problems: result.error.issues.flatMap(describeIssue) };
}

/** Like validateConfig, but starts from JSON text. */
export function parseConfig(json: string): Checked<ChartConfig> {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return {
      ok: false,
      problems: [{ path: [], message: "This isn't valid JSON. Look for a missing comma, quote, or bracket." }],
    };
  }
  return validateConfig(value);
}

function describeIssue(issue: z.core.$ZodIssue): Problem[] {
  const path = issue.path.map((part) => (typeof part === 'number' ? part : String(part)));
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map((key) => ({ path: [...path, key], message: `There is no field named "${key}" here.` }));
  }
  if (issue.code === 'invalid_type' && issue.input === undefined && issue.message.endsWith('received undefined')) {
    return [{ path, message: `"${path.at(-1)}" is required.` }];
  }
  if (issue.code === 'invalid_union' && issue.discriminator) {
    // Zod lists the choices on the issue, though its types don't say so.
    const options = (issue as { options?: unknown[] }).options ?? [];
    const choices = options.map((option) => JSON.stringify(option)).join(', ');
    return [{ path, message: `"${issue.discriminator}" must be one of: ${choices}.` }];
  }
  if (issue.code === 'invalid_value') {
    return [{ path, message: `Use ${issue.values.map((value) => JSON.stringify(value)).join(', ')}.` }];
  }
  return [{ path, message: issue.message }];
}

/** Writes a path the way people refer to it, such as "series[0].column". */
export function formatPath(path: Problem['path']): string {
  return path.map((part, i) => (typeof part === 'number' ? `[${part}]` : i > 0 ? `.${part}` : part)).join('');
}
