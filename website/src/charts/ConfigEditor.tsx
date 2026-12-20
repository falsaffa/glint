import { autocompletion } from '@codemirror/autocomplete';
import { json } from '@codemirror/lang-json';
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { useMemo } from 'react';

import { CodeEditor } from '../components/CodeEditor';
import { chartJsonSchema } from './config';
import { completeConfig, locatePath, locateSyntaxError } from './jsonAssist';
import type { JsonSchema } from './jsonSchema';
import { resolveChart, type ChartData } from './resolve';
import { parseConfig } from './validate';

interface Props {
  value: string;
  onChange: (value: string) => void;
  /** Used to suggest columns, and to mark fields that don't fit the data. */
  data: ChartData;
  height: string;
}

const schema = chartJsonSchema() as JsonSchema;

/** Edits a chart config as JSON, with suggestions, and with errors marked in place. */
export function ConfigEditor({ value, onChange, data, height }: Props) {
  const extensions = useMemo(
    () => [
      json(),
      lintGutter(),
      linter(
        ({ state }): Diagnostic[] => {
          const parsed = parseConfig(state.doc.toString());
          const checked = parsed.ok ? resolveChart(parsed.value, data) : parsed;
          if (checked.ok) {
            return [];
          }
          const syntaxError = locateSyntaxError(state);
          return checked.problems.map(({ path, message }) => ({
            ...(syntaxError ?? locatePath(state, path)),
            severity: 'error',
            message,
          }));
        },
        { delay: 250 },
      ),
      autocompletion({ override: [completeConfig(schema, data.columns.map((column) => column.name))] }),
    ],
    [data],
  );
  return <CodeEditor label="Chart config" height={height} value={value} onChange={onChange} extensions={extensions} />;
}
