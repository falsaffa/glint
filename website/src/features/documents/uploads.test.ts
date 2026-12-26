import { expect, test } from 'vitest';

import { refusalOf, refusalOfFile } from './uploads';

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));

test('PNG, JPEG, GIF, and WebP are taken, told by their first bytes', () => {
  expect(refusalOf(bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a], 'rest'))).toBeNull();
  expect(refusalOf(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBeNull();
  expect(refusalOf(bytes('GIF87a'))).toBeNull();
  expect(refusalOf(bytes('GIF89a'))).toBeNull();
  expect(refusalOf(bytes('RIFF', [1, 2, 3, 4], 'WEBPVP8 '))).toBeNull();
});

test('SVG, HEIC, and anything else are refused, saying why, whatever the file is called', async () => {
  expect(refusalOf(bytes('<?xml version="1.0"?>\n<SVG xmlns="http://www.w3.org/2000/svg">'))).toMatch(/^SVG images aren’t accepted/);
  expect(refusalOf(bytes([0, 0, 0, 0x18], 'ftypheic'))).toMatch(/^HEIC photos aren’t accepted.*File › Export/);
  expect(refusalOf(bytes([0, 0, 0, 0x18], 'ftypmif1'))).toMatch(/^HEIC/);
  expect(refusalOf(bytes('RIFF', [1, 2, 3, 4], 'WAVE'))).toBe(
    'Glint takes PNG, JPEG, GIF, and WebP images, and this file isn’t one of them.',
  );
  expect(refusalOf(bytes('Just some text'))).toMatch(/^Glint takes PNG/);
  expect(refusalOf(new Uint8Array())).toBe('This file is empty.');

  expect(await refusalOfFile(new File(['<svg></svg>'], 'chart.png', { type: 'image/png' }))).toMatch(/^SVG/);
  expect(await refusalOfFile(new File([bytes([0xff, 0xd8, 0xff])], 'photo.txt'))).toBeNull();
});
