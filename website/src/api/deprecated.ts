import type { DescMessage, Message } from '@bufbuild/protobuf';
import { reflect, type ReflectMessage } from '@bufbuild/protobuf/reflect';
import type { Interceptor } from '@connectrpc/connect';

/**
 * Lists the deprecated fields that a request sets, at any depth, such as sql
 * where the API now takes query. The server still reads them, for older
 * clients, so nothing would fail if the website sent one.
 */
export function deprecatedFieldsIn(schema: DescMessage, message: Message): string[] {
  const found: string[] = [];
  const visit = (m: ReflectMessage, path: string) => {
    for (const field of m.fields) {
      if (!m.isSet(field)) {
        continue;
      }
      const at = path ? `${path}.${field.localName}` : field.localName;
      if (field.deprecated) {
        found.push(at);
      }
      if (field.fieldKind === 'message') {
        visit(m.get(field) as ReflectMessage, at);
      } else if (field.fieldKind === 'list' && field.listKind === 'message') {
        let i = 0;
        for (const item of m.get(field) as Iterable<ReflectMessage>) {
          visit(item, `${at}[${i++}]`);
        }
      } else if (field.fieldKind === 'map' && field.mapKind === 'message') {
        for (const [key, value] of m.get(field) as Iterable<[unknown, ReflectMessage]>) {
          visit(value, `${at}[${String(key)}]`);
        }
      }
    }
  };
  visit(reflect(schema, message), '');
  return found;
}

/**
 * Says in the console when the website sends a deprecated field. The request
 * still goes, so nobody is stopped, and the browser tests fail on it.
 */
export const warnOfDeprecatedFields: Interceptor = (next) => (req) => {
  if (!req.stream) {
    const found = deprecatedFieldsIn(req.method.input, req.message);
    if (found.length > 0) {
      console.error(`${req.method.name} was sent deprecated fields: ${found.join(', ')}`);
    }
  }
  return next(req);
};
