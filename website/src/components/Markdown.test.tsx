import { fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { renderRoutes } from '../test-utils';
import Markdown from './Markdown';

afterEach(() => vi.restoreAllMocks());

function show(text: string) {
  const errors = vi.spyOn(console, 'error');
  const view = renderRoutes(
    [
      { path: '/', element: <Markdown text={text} /> },
      { path: '*', element: <p>Elsewhere</p> },
    ],
    '/',
  );
  // Such as elements where they can't be.
  expect(errors).not.toHaveBeenCalled();
  return { ...view, root: document.querySelector('.glint-markdown')! };
}

test('headings go one step down, and stay in order below the dashboard’s name', () => {
  show('# One\n\n## Two\n\n### Three\n\n#### Four\n\n###### Six');
  const levels = screen.getAllByRole('heading').map((h) => [h.tagName, h.textContent]);
  expect(levels).toEqual([
    ['H3', 'One'],
    ['H4', 'Two'],
    ['H5', 'Three'],
    ['H6', 'Four'],
    ['H6', 'Six'],
  ]);
});

test('lists, code, quotes, tables, and lines are drawn with their own elements', () => {
  const { root } = show(
    [
      'Some **bold**, *italic*, ~~struck~~ and `code`',
      '- one\n  1. inner\n- two',
      '3. three\n4. four',
      '- [ ] open\n- [x] closed',
      '```sql\nSELECT 1\n```',
      '> quoted',
      '| City | Total |\n|---|--:|\n| York | 3 |',
      '---',
    ].join('\n\n'),
  );
  for (const selector of ['strong', 'em', 'del', 'ul ol', 'p code', 'pre', 'blockquote p', 'table', '[role=separator]']) {
    expect(root.querySelector(selector), selector).toBeTruthy();
  }
  expect(root.querySelector('ol[start="3"]')).toBeTruthy();
  expect(root.querySelector('pre')!.textContent).toBe('SELECT 1\n');
  expect(root.querySelector('pre code')).toBeNull();
  expect(screen.getAllByRole('img').map((box) => box.getAttribute('aria-label'))).toEqual(['Not done', 'Done']);
  // A checklist can only be changed by editing the text.
  expect(root.querySelector('input')).toBeNull();
  expect(screen.getByRole('cell', { name: '3' }).style.textAlign).toBe('right');
});

test('HTML shows as it was typed', () => {
  const { root } = show('<script>alert(1)</script>\n\nHi <img src=x onerror=alert(1)> <b>there</b>');
  expect(root.querySelector('script, img, b')).toBeNull();
  expect(root.textContent).toContain('<script>alert(1)</script>');
  expect(root.textContent).toContain('<img src=x onerror=alert(1)>');
});

test('only web and email addresses are links', () => {
  const { root } = show(
    [
      '[js](javascript:alert(1))',
      '[js2](JaVaScRiPt:alert(1))',
      '[data](data:text/html,x)',
      '[file](file:///etc/passwd)',
      '[place](#there)',
      '[page](page)',
      '[bad](https://[)',
      '[web](https://a.example/x)',
      '[sneaky](//b.example/x)',
      '[mail](mailto:ada@a.example)',
      'https://c.example',
    ].join('\n\n'),
  );
  const links = [...root.querySelectorAll('a')].map((a) => [a.textContent, a.href, a.target, a.rel]);
  expect(links).toEqual([
    ['web', 'https://a.example/x', '_blank', 'noopener noreferrer'],
    ['sneaky', `${window.location.protocol}//b.example/x`, '_blank', 'noopener noreferrer'],
    ['mail', 'mailto:ada@a.example', '', 'noopener noreferrer'],
    ['https://c.example', 'https://c.example/', '_blank', 'noopener noreferrer'],
  ]);
  expect(root.textContent).toContain('js');
  expect(root.textContent).toContain('place');
});

test('a link in this Glint goes through the router', async () => {
  const { router } = show(`[plan](/dashboards/b2?x=1) and [full](${window.location.origin}/browse)`);
  const [plan, full] = screen.getAllByRole('link');
  expect([plan!.getAttribute('target'), full!.getAttribute('href')]).toEqual([null, '/browse']);
  fireEvent.click(plan!);
  expect(await screen.findByText('Elsewhere')).toBeTruthy();
  expect(router.state.location.pathname + router.state.location.search).toBe('/dashboards/b2?x=1');
});

test('images aren’t loaded, and show as links', () => {
  const { root } = show(
    '![A map](https://a.example/map.png) ![](https://a.example/b.png) [![Badge](https://a.example/c.png)](https://a.example)',
  );
  expect(root.querySelector('img')).toBeNull();
  expect([...root.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
    ['A map', 'https://a.example/map.png'],
    ['https://a.example/b.png', 'https://a.example/b.png'],
    ['Badge', 'https://a.example/'],
  ]);
});
