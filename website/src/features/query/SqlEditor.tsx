import { PostgreSQL, sql, type SQLNamespace } from '@codemirror/lang-sql';
import { useMemo } from 'react';

import { CodeEditor, type TextSpan } from '../../components/CodeEditor';
import type { SchemaTable } from './schemaSlice';

interface Props {
  value: string;
  tables: SchemaTable[];
  onChange: (value: string) => void;
  onRun: () => void;
  /** Parts of the SQL to point out. */
  highlighted?: TextSpan[] | null;
}

function language(tables: SchemaTable[]) {
  const schema: Record<string, Record<string, string[]>> = {};
  for (const table of tables) {
    (schema[table.schema] ??= {})[table.name] = table.columns.map((column) => column.name);
  }
  return sql({ dialect: PostgreSQL, schema: schema as SQLNamespace, defaultSchema: 'public' });
}

/** A SQL editor that suggests the connection's tables and columns. */
export function SqlEditor({ value, tables, onChange, onRun, highlighted }: Props) {
  const extensions = useMemo(() => language(tables), [tables]);
  return (
    <CodeEditor
      label="SQL"
      height="100%"
      value={value}
      onChange={onChange}
      onSubmit={onRun}
      extensions={extensions}
      highlighted={highlighted}
      underHeader
    />
  );
}
