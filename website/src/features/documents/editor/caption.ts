/**
 * A caption as the caption editor reads it: one paragraph of inline Markdown.
 * A caption shows only inline Markdown, so what would start a heading, a list,
 * a quote, a rule, or a code block is its text, and lines run together, as the
 * Markdown component shows them.
 */
export function asOneParagraph(caption: string): string {
  const line = caption.trim().replace(/\s*\n\s*/g, ' ');
  if (/^([-*_])(\s*\1){2,}$/.test(line)) return `\\${line}`;
  return line
    .replace(/^(\d+)([.)](\s|$))/, '$1\\$2')
    .replace(/^([-+*](\s|$)|#{1,6}(\s|$)|>|`{3}|~{3})/, '\\$1');
}
