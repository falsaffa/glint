/** Where something is in a config, such as ['series', 0, 'column']. */
export type Path = (string | number)[];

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
  minimum?: number;
  maximum?: number;
  maxLength?: number;
}

/** All the schemas that could describe the value at a path. */
export function schemasAt(root: JsonSchema, path: Path): JsonSchema[] {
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
