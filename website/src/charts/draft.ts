import type { ChartConfig } from './config';
import { parseConfig, validateConfig } from './validate';

/**
 * A chart config while it's being edited, as a form or as JSON. The JSON is what
 * counts, because it may be unfinished.
 */
export interface ChartDraft {
  json: string;
  /** The last JSON that fit the format, or whatever the form has just produced. */
  config: ChartConfig;
  /** False while the JSON has a mistake, so `config` is older than it. */
  configIsCurrent: boolean;
}

export function draftFromConfig(config: ChartConfig): ChartDraft {
  // Validating also puts the fields in their usual order.
  const valid = validateConfig(config);
  const tidy = valid.ok ? valid.value : config;
  return { json: JSON.stringify(tidy, null, 2), config: tidy, configIsCurrent: true };
}

export function draftFromJson(json: string, previous: ChartDraft): ChartDraft {
  const parsed = parseConfig(json);
  return { json, config: parsed.ok ? parsed.value : previous.config, configIsCurrent: parsed.ok };
}
