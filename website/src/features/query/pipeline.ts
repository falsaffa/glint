/*
 * MongoDB's queries in the editor: a collection and an aggregation pipeline,
 * as JSON. This lays them out, adds stages for Count in the query, and
 * suggests names. It works on the editor's own syntax tree and copies every
 * value as it's written, so a number never changes. What runs is always what
 * the editor shows, and the server reads and checks it.
 */

import type { Completion, CompletionContext, CompletionResult, CompletionSource } from '@codemirror/autocomplete';
import { jsonLanguage } from '@codemirror/lang-json';
import type { SyntaxNode } from '@lezer/common';

import type { SchemaTable } from './schemaSlice';

/** Wider than this, an object or a list is laid out over several lines. */
const width = 80;

/** Reads JSON with the editor's parser, or null if it has errors. */
function parse(text: string): SyntaxNode | null {
  const tree = jsonLanguage.parser.parse(text);
  let broken = false;
  tree.iterate({
    enter: (node) => {
      if (node.type.isError) {
        broken = true;
      }
      return !broken;
    },
  });
  return broken ? null : tree.topNode.firstChild;
}

const children = (node: SyntaxNode, name: string) => node.getChildren(name);

/** The values in an array, or the properties of an object. */
function items(node: SyntaxNode): SyntaxNode[] {
  if (node.name === 'Array') {
    const out: SyntaxNode[] = [];
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (!['[', ']', ','].includes(child.name)) {
        out.push(child);
      }
    }
    return out;
  }
  return children(node, 'Property');
}

/**
 * Lays a query out, two spaces deep, putting each object or list on one line
 * when it fits. Returns null for text that isn't JSON, which is left as it is.
 */
export function formatPipeline(text: string): string | null {
  const root = parse(text);
  if (!root) {
    return null;
  }
  const at = (node: SyntaxNode) => text.slice(node.from, node.to);
  const write = (node: SyntaxNode, indent: string): string => {
    if (node.name === 'Property') {
      const name = node.getChild('PropertyName')!;
      const value = node.lastChild!;
      return `${at(name)}: ${write(value, indent)}`;
    }
    if (node.name !== 'Object' && node.name !== 'Array') {
      return at(node);
    }
    const [open, close] = node.name === 'Object' ? ['{', '}'] : ['[', ']'];
    const parts = items(node);
    if (parts.length === 0) {
      return open + close;
    }
    const inner = `${indent}  `;
    const oneLine = `${open}${parts.map((p) => write(p, inner)).join(', ')}${close}`;
    if (!oneLine.includes('\n') && indent.length + oneLine.length <= width) {
      return oneLine;
    }
    return `${open}\n${parts.map((p) => inner + write(p, inner)).join(',\n')}\n${indent}${close}`;
  };
  return write(root, '');
}

/** The value of a property of an object node, by its name. */
function property(object: SyntaxNode, name: string, text: string): SyntaxNode | null {
  for (const p of children(object, 'Property')) {
    const key = p.getChild('PropertyName');
    if (key && JSON.parse(text.slice(key.from, key.to)) === name) {
      return p.lastChild;
    }
  }
  return null;
}

/**
 * Adds stages to the end of the pipeline that count each value of a column,
 * for Count in the query. The column keeps its name, beside the counts.
 * Returns null for a query it can't read.
 */
export function countInPipeline(text: string, column: string): { sql: string; counts: string } | null {
  const root = parse(text);
  const pipeline = root?.name === 'Object' ? property(root, 'pipeline', text) : null;
  if (!pipeline || pipeline.name !== 'Array' || column.startsWith('$') || column === '') {
    return null;
  }
  const counts = column === 'count' ? 'how_many' : 'count';
  const name = JSON.stringify(column);
  const stages = [
    `{"$group": {"_id": ${JSON.stringify(`$${column}`)}, ${JSON.stringify(counts)}: {"$sum": 1}}}`,
    `{"$sort": {"_id": 1}}`,
    `{"$project": {"_id": 0, ${name}: "$_id", ${JSON.stringify(counts)}: 1}}`,
  ];
  const close = pipeline.to - 1;
  const before = text.slice(0, close).trimEnd();
  const empty = items(pipeline).length === 0;
  // In the style of the stages before them, one to a line.
  const indent = /\n([ \t]*)\{[^\n]*$/.exec(text.slice(pipeline.from, close))?.[1] ?? '    ';
  const lineEnd = text.slice(before.length, close).includes('\n') ? text.slice(before.length, close) : '\n  ';
  const added = stages.map((s) => `\n${indent}${s}`).join(',');
  return { sql: `${before}${empty ? '' : ','}${added}${lineEnd}${text.slice(close)}`, counts };
}

/** MongoDB's stages, which the server allows, for suggestions. */
const stages = [
  '$match', '$project', '$addFields', '$set', '$unset', '$group', '$sort', '$limit', '$skip', '$count', '$unwind',
  '$lookup', '$graphLookup', '$unionWith', '$facet', '$bucket', '$bucketAuto', '$sortByCount', '$replaceRoot',
  '$replaceWith', '$sample', '$setWindowFields', '$densify', '$fill', '$redact', '$geoNear', '$documents',
];

/** Common operators, for suggestions. */
const operators = [
  '$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$nin', '$and', '$or', '$not', '$nor', '$exists', '$type',
  '$expr', '$regex', '$elemMatch', '$size', '$sum', '$avg', '$min', '$max', '$first', '$last', '$push',
  '$addToSet', '$count', '$dateTrunc', '$dateToString', '$year', '$month', '$dayOfMonth', '$cond', '$ifNull',
  '$concat', '$toString', '$toInt', '$toDouble', '$toDecimal', '$toDate', '$multiply', '$divide', '$add',
  '$subtract', '$round', '$literal', '$getField', '$arrayElemAt', '$filter', '$map', '$reduce', '$switch',
];

/** Keys whose value is a collection's name. */
const collectionKeys = new Set(['collection', 'from', 'coll']);

/**
 * The string the cursor is in, from the text before it: where it starts,
 * whether it's a key, and the key of the value it is. Null outside one. The
 * syntax tree can't say, since a string being typed isn't finished yet.
 */
export function stringBefore(text: string): { from: number; key: boolean; of: string | null } | null {
  const stack: { object: boolean; expectsKey: boolean; key: string | null }[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const top = stack.at(-1);
    if (c === '{' || c === '[') {
      stack.push({ object: c === '{', expectsKey: c === '{', key: null });
    } else if (c === '}' || c === ']') {
      stack.pop();
    } else if (c === ':' && top) {
      top.expectsKey = false;
    } else if (c === ',' && top?.object) {
      top.expectsKey = true;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') {
        j += text[j] === '\\' ? 2 : 1;
      }
      const isKey = !!top?.object && top.expectsKey;
      if (j >= text.length) {
        return { from: i + 1, key: isKey, of: isKey ? null : (top?.key ?? null) };
      }
      if (isKey && top) {
        top.key = text.slice(i + 1, j);
      }
      i = j;
    }
  }
  return null;
}

/**
 * Suggests collections after "collection" and "from", fields such as
 * "$created_at" from the synced schema, and stage and operator names.
 */
export function pipelineCompletions(tables: SchemaTable[]): CompletionSource {
  const collections: Completion[] = tables.map((t) => ({ label: t.name, type: 'class' }));
  const fields: Completion[] = [...new Set(tables.flatMap((t) => t.columns.map((c) => c.name)))].map((name) => ({
    label: `$${name}`,
    type: 'property',
  }));
  const names: Completion[] = [
    ...stages.map((label) => ({ label, type: 'keyword', boost: 1 })),
    ...operators.map((label) => ({ label, type: 'function' })),
  ];
  return (context: CompletionContext): CompletionResult | null => {
    const inside = stringBefore(context.state.sliceDoc(0, context.pos));
    if (!inside) {
      return null;
    }
    const typed = context.state.sliceDoc(inside.from, context.pos);
    const options = inside.key
      ? typed.startsWith('$')
        ? names
        : null
      : inside.of !== null && collectionKeys.has(inside.of)
        ? collections
        : typed.startsWith('$')
          ? fields
          : null;
    return options ? { from: inside.from, options, validFor: /^[\w$.]*$/ } : null;
  };
}
