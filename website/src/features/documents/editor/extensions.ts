import { mergeAttributes, type AnyExtension } from '@tiptap/core';
import { Document } from '@tiptap/extension-document';
import { Heading } from '@tiptap/extension-heading';
import { Link } from '@tiptap/extension-link';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { renderTableToMarkdown, Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { CharacterCount, Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import { marked } from 'marked';
import StarterKit from '@tiptap/starter-kit';

/**
 * Marked's reader with HTML switched off: a tag is the text it was typed as, as
 * on dashboards. It's never run, and never becomes formatting.
 */
class NoHTML extends marked.Tokenizer {
  override html(): undefined {
    return undefined;
  }
  override tag(): undefined {
    return undefined;
  }
}

/**
 * Tiptap writes every &, <, and > in text as an entity, so R&D would be saved as
 * R&amp;D. Only what could start HTML needs it: < always, an & that reads as an
 * entity, and a > that could start a quote. Tiptap calls this on text outside
 * code, just after it encodes all three, so the encoding is undone exactly first.
 */
function escapeLess(manager: unknown) {
  const m = manager as { escapeMarkdownSyntax?: (text: string) => string };
  const escape = m.escapeMarkdownSyntax?.bind(manager);
  if (!escape) {
    throw new Error('Tiptap no longer escapes Markdown as Glint expects.');
  }
  m.escapeMarkdownSyntax = (text) =>
    escape(
      text
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/&(?=#?\w+;)/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/^>/, '&gt;'),
    );
}

/** Links as the Markdown component has them: web and email addresses, and Glint's own pages. */
const linkExtension = Link.extend({
  // An address written on its own stays on its own, rather than becoming [address](address).
  renderMarkdown(node, h, context) {
    const href = String(node.attrs?.href ?? '');
    const text = h.renderChildren(node);
    // A mark is written around its text, which comes separately.
    const marked: unknown = context?.meta?.markText;
    const shown = typeof marked === 'string' ? marked : text;
    if (shown === href || `mailto:${shown}` === href) {
      return text;
    }
    const title = String(node.attrs?.title ?? '').replace(/["\\]/g, '\\$&');
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`;
  },
}).configure({
  openOnClick: false,
  autolink: true,
  linkOnPaste: true,
  protocols: ['http', 'https', 'mailto'],
  // Only web and email addresses, and Glint's own pages, are links: as in the Markdown component.
  isAllowedUri: (url) => /^(https?:|mailto:|\/)/i.test(url),
  HTMLAttributes: { rel: 'noopener noreferrer', target: null },
});

/** Markdown in and out, with HTML read as the text it was typed as, and only what could start HTML escaped. */
const markdownExtension = Markdown.extend({
  onBeforeCreate(event) {
    this.parent?.(event);
    escapeLess(this.editor.markdown);
  },
}).configure({ markedOptions: { tokenizer: new NoHTML() } });

/**
 * Only what Markdown can hold: no underline, colors, fonts, or alignment. Text
 * written in the editor then reads back as Markdown exactly, for search and AI
 * apps. Headings keep every level, so Markdown from elsewhere loses nothing,
 * though the toolbar offers three.
 */
export const textExtensions: AnyExtension[] = [
  StarterKit.configure({ underline: false, link: false, heading: false }),
  Heading.extend({
    // One step down, as in the Markdown component, so that nothing outranks the title: # is Heading 2.
    renderHTML({ node, HTMLAttributes }) {
      const level = Number(node.attrs.level);
      return [
        `h${Math.min(level + 2, 6)}`,
        mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, { 'data-level': level }),
        0,
      ];
    },
    // Copied in the editor, a heading keeps its level. From elsewhere, h1 is #.
    parseHTML() {
      return [
        ...this.options.levels.map((level: number) => ({
          tag: `h${Math.min(level + 2, 6)}[data-level="${level}"]`,
          priority: 60,
          attrs: { level },
        })),
        ...(this.parent?.() ?? []),
      ];
    },
  }),
  linkExtension,
  TaskList,
  TaskItem.configure({ nested: true }),
  Table.extend({
    // Tiptap's own writer puts blank lines around a table, which the blocks between them already have.
    renderMarkdown: (node, h) => renderTableToMarkdown(node, h).replace(/^\n+|\n+$/g, ''),
    // Drawn as a table reads, by design/table.css.
  }).configure({ resizable: false, HTMLAttributes: { class: 'glint-table' } }),
  TableRow,
  // A cell holds one line, as a document's table keeps it: Enter doesn't start another.
  TableHeader.extend({ content: 'paragraph' }),
  TableCell.extend({ content: 'paragraph' }),
  markdownExtension,
];

/** The most characters a caption holds. */
export const maxCaption = 1000;

/**
 * A caption: one paragraph, with only bold, italic, code, and links, which is
 * all the Markdown component shows of one.
 */
export const captionExtensions: AnyExtension[] = [
  StarterKit.configure({
    document: false,
    heading: false,
    blockquote: false,
    bulletList: false,
    orderedList: false,
    listItem: false,
    listKeymap: false,
    codeBlock: false,
    horizontalRule: false,
    hardBreak: false,
    strike: false,
    underline: false,
    link: false,
    dropcursor: false,
    gapcursor: false,
    trailingNode: false,
  }),
  Document.extend({ content: 'paragraph' }),
  linkExtension,
  markdownExtension,
  CharacterCount.configure({ limit: maxCaption }),
  Placeholder.configure({ placeholder: 'Add a caption' }),
];
