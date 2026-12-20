import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';

/** The parts of JSON Schema that our config uses. */
export interface JsonSchema {
  description?: string;
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  additionalProperties?: JsonSchema | boolean;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  enum?: unknown[];
  const?: unknown;
}

type Path = (string | number)[];

const values = new Set(['Object', 'Array', 'String', 'Number', 'True', 'False', 'Null']);

const read = (state: EditorState, node: SyntaxNode) => state.sliceDoc(node.from, node.to);

function propertyName(state: EditorState, property: SyntaxNode): string {
  const name = property.getChild('PropertyName');
  try {
    return name ? (JSON.parse(read(state, name)) as string) : '';
  } catch {
    return '';
  }
}

function childValues(node: SyntaxNode): SyntaxNode[] {
  const found: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (values.has(child.name)) {
      found.push(child);
    }
  }
  return found;
}

/** Finds the text that a config path refers to, or the closest part that exists. */
export function locatePath(state: EditorState, path: Path): { from: number; to: number } {
  let node = childValues(syntaxTree(state).topNode)[0];
  if (!node) {
    return { from: 0, to: state.doc.length };
  }
  let range = { from: node.from, to: Math.min(node.to, node.from + 1) };
  for (const part of path) {
    let next: SyntaxNode | undefined;
    if (typeof part === 'number') {
      next = childValues(node)[part];
      range = next ?? range;
    } else {
      const property: SyntaxNode | undefined = node
        .getChildren('Property')
        .find((child) => propertyName(state, child) === part);
      next = property && childValues(property)[0];
      range = property?.getChild('PropertyName') ?? range;
    }
    if (!next) {
      break;
    }
    // Underline simple values themselves, but only the name of objects and lists.
    if (next.name !== 'Object' && next.name !== 'Array') {
      range = next;
    }
    node = next;
  }
  return { from: range.from, to: range.to };
}

/** Where the first syntax error is, if there is one. */
export function locateSyntaxError(state: EditorState): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null;
  syntaxTree(state).iterate({
    enter: (node) => {
      if (node.type.isError && !found) {
        found = { from: node.from, to: node.to };
      }
      return !found;
    },
  });
  return found;
}

/** The path from the top of the document to a node. */
function pathTo(state: EditorState, node: SyntaxNode): Path {
  const path: Path = [];
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (parent.name === 'Property') {
      path.unshift(propertyName(state, parent));
    } else if (parent.name === 'Array') {
      const { from } = child;
      path.unshift(childValues(parent).filter((item) => item.from < from).length);
    }
  }
  return path;
}

/** All the schemas that could describe the value at a path. */
function schemasAt(root: JsonSchema, path: Path): JsonSchema[] {
  const expand = (schema: JsonSchema): JsonSchema[] => [
    schema,
    ...(schema.anyOf ?? []).flatMap(expand),
    ...(schema.oneOf ?? []).flatMap(expand),
  ];
  return path.reduce(
    (schemas, part) =>
      schemas.flatMap((schema) => {
        const next =
          typeof part === 'number'
            ? schema.items
            : (schema.properties?.[part] ??
              (typeof schema.additionalProperties === 'object' ? schema.additionalProperties : undefined));
        return next ? expand(next) : [];
      }),
    expand(root),
  );
}

/** Suggests field names and values from the schema, and column names from the data. */
export function completeConfig(schema: JsonSchema, columns: string[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const { state, pos } = context;
    let node: SyntaxNode = syntaxTree(state).resolveInner(pos, -1);
    // Step out of punctuation to the object, list, or field it belongs to.
    if ((node.type.isError || /^[{[,:]$/.test(node.name)) && node.parent) {
      node = node.parent;
    }
    const typed = context.matchBefore(/"?[\w ]*/);
    const isText = node.name === 'PropertyName' || node.name === 'String';
    const from = isText ? node.from : (typed?.from ?? pos);
    const to = isText ? node.to : pos;
    if (!context.explicit && from === pos) {
      return null;
    }

    const property = node.name === 'Property' ? node : node.parent?.name === 'Property' ? node.parent : null;
    const inValue = property !== null && node.name !== 'PropertyName' && node.name !== 'Object';
    if (inValue || (node.name === 'String' && node.parent?.name === 'Array')) {
      const path = property ? [...pathTo(state, property), propertyName(state, property)] : pathTo(state, node);
      const isColumn = path.at(-1) === 'column';
      const options = isColumn
        ? columns
        : schemasAt(schema, path).flatMap((s) => s.enum ?? (s.const !== undefined ? [s.const] : s.type === 'boolean' ? [true, false] : []));
      return options.length === 0
        ? null
        : { from, to, options: [...new Set(options)].map((value) => ({ label: JSON.stringify(value), type: 'constant' })) };
    }

    const object = node.name === 'Object' ? node : node.name === 'PropertyName' ? node.parent?.parent : null;
    if (object?.name !== 'Object') {
      return null;
    }
    const used = new Set(
      object
        .getChildren('Property')
        .filter((child) => child.from !== node.parent?.from || node.name !== 'PropertyName')
        .map((child) => propertyName(state, child)),
    );
    const fields = new Map(
      schemasAt(schema, pathTo(state, object)).flatMap((s) =>
        Object.entries(s.properties ?? {}).map(([name, field]) => [name, { field, required: s.required?.includes(name) }] as const),
      ),
    );
    const hasValue = node.name === 'PropertyName' && node.nextSibling !== null && !node.nextSibling.type.isError;
    return {
      from,
      to,
      options: [...fields]
        .filter(([name]) => !used.has(name))
        .map(([name, { field, required }]) => ({
          label: `"${name}"`,
          apply: hasValue ? `"${name}"` : `"${name}": `,
          type: 'property',
          info: field.description,
          boost: required ? 1 : 0,
        })),
    };
  };
}
