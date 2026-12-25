import { Editor } from '@tiptap/core';
import { afterEach, expect, test } from 'vitest';

import { asOneParagraph } from './caption';
import { captionExtensions } from './extensions';

let editor: Editor | null = null;
afterEach(() => editor?.destroy());

function read(caption: string) {
  editor?.destroy();
  editor = new Editor({ extensions: captionExtensions, content: asOneParagraph(caption), contentType: 'markdown' });
  return editor;
}

test.each([
  'Most came from **Leeds**, *after* the `sale`. See [the chart](/charts/abc).',
  'R&D spent 3 &lt; 4 > 2.',
  'Plain words.',
  '*Before* the sale, **most** came from Leeds.',
  '#3 of the year.',
])('a caption keeps its inline Markdown: %s', (caption) => {
  expect(read(caption).getMarkdown()).toBe(caption);
});

test.each([
  ['# Not a heading', '# Not a heading'],
  ['- not a list', '- not a list'],
  ['> not a quote', '> not a quote'],
  ['1. not a list', '1. not a list'],
  ['* not a list', '* not a list'],
  ['--- not a rule', '--- not a rule'],
  ['***', '***'],
  ['```', '```'],
  ['Two\n\nparagraphs', 'Two paragraphs'],
  ['Some <b>tag</b>', 'Some <b>tag</b>'],
])('a caption is one paragraph of text and inline formatting: %s', (caption, shown) => {
  const written = read(caption).getMarkdown();
  expect(editor!.getText()).toBe(shown);
  expect(editor!.state.doc.childCount).toBe(1);
  // What it writes reads back as the same.
  expect(read(written).getText()).toBe(shown);
});

test('a caption holds at most 1,000 characters', () => {
  read('x'.repeat(999));
  editor!.commands.insertContent('yy');
  expect(editor!.getText()).toHaveLength(999);
  editor!.commands.insertContent('y');
  expect(editor!.getText()).toHaveLength(1000);
});
