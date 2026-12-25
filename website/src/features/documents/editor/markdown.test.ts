import { Editor } from '@tiptap/core';
import { afterEach, expect, test } from 'vitest';

import { textExtensions } from './extensions';

let editor: Editor | null = null;
afterEach(() => editor?.destroy());

/** Markdown read into the editor and written back out, as saving does. */
function roundTrip(markdown: string): string {
  editor = new Editor({ extensions: textExtensions, content: markdown, contentType: 'markdown' });
  return editor.getMarkdown();
}

// Every kind in the table in "Text on dashboards", as people and AI apps write it.
const fixtures: Record<string, string> = {
  headings: '# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six',
  emphasis: 'Some **bold**, *italic*, and ~~struck~~ words.',
  'bulleted list': '- One\n- Two\n- Three',
  'numbered list': '1. One\n2. Two\n3. Three',
  'nested lists': '- One\n  - Inner\n    1. Deeper\n- Two',
  checklist: '- [ ] To do\n- [x] Done',
  'inline code': 'Run `SELECT 1` first.',
  'code block': '```\nSELECT region, sum(amount)\nFROM orders\n```',
  quote: '> Refunds rose on **December 14**.',
  // Columns are padded to line up, as Glint writes them.
  table: '| Region | Total |\n| ------ | ----- |\n| North  | 300   |\n| South  | 240   |',
  'table among text': 'Before\n\n| Region | Total |\n| ------ | ----- |\n| North  | 300   |\n\nAfter',
  'email address': 'Write to ada@example.com today.',
  'everything at once':
    '## Refunds\n\nThey rose **sharply** on *December 14*.\n\n- [x] Checked the orders\n- [ ] Asked the shop\n\n> It was the sale.\n\n1. First\n2. Second\n   - Inner',
  line: 'Above\n\n---\n\nBelow',
  link: 'See [the dashboard](/dashboards/abc) and [Glint](https://example.com).',
  'bare address': 'Read https://example.com/notes for more.',
  'paragraphs': 'One paragraph.\n\nAnother one.',
};

// HTML is text, as on dashboards: it's never run, and never becomes formatting.
// It's written back with < as &lt;, so no other reader of the Markdown runs it
// either, and nothing else is changed. Each is the Markdown read, the Markdown
// written, and the text shown.
const asText: Record<string, [string, string, string]> = {
  'inline HTML': ['Some <b>tag</b> here.', 'Some &lt;b>tag&lt;/b> here.', 'Some <b>tag</b> here.'],
  'a script': ['<script>alert(1)</script>', '&lt;script>alert(1)&lt;/script>', '<script>alert(1)</script>'],
  'an image tag': ['<img src=x onerror=alert(1)>', '&lt;img src=x onerror=alert(1)>', '<img src=x onerror=alert(1)>'],
  ampersands: ['R&D and Q&A', 'R&D and Q&A', 'R&D and Q&A'],
  'an entity': ['Write &amp;lt; for &lt;', 'Write &amp;lt; for &lt;', 'Write &lt; for <'],
  'greater than': ['Revenue > 100', 'Revenue > 100', 'Revenue > 100'],
  'greater than first': ['&gt; 100 orders', '&gt; 100 orders', '> 100 orders'],
  'code keeps them': ['`a <b> && c`', '`a <b> && c`', 'a <b> && c'],
};

test.each(Object.entries(asText))('%s stays text', (_, [markdown, written, shown]) => {
  expect(roundTrip(markdown)).toBe(written);
  expect(JSON.stringify(editor!.getJSON())).not.toMatch(/"type":"(bold|image|html)/);
  expect(editor!.getText()).toBe(shown);
  // What was written reads back as the same text.
  editor!.destroy();
  expect(roundTrip(written)).toBe(written);
  expect(editor!.getText()).toBe(shown);
});

test('characters Markdown uses are kept as typed', () => {
  expect(roundTrip('2 \\* 3 is not \\*emphasis\\*')).toBe('2 \\* 3 is not \\*emphasis\\*');
});

test.each(Object.entries(fixtures))('%s reads back as written', (_, markdown) => {
  expect(roundTrip(markdown)).toBe(markdown);
});
