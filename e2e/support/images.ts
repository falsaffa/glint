// Images for the tests, made here so no files need keeping, and ways to put
// them into a page as a person does: dropped, pasted, or picked.
import { crc32, deflateSync } from 'node:zlib';

import type { Locator, Page } from '@playwright/test';

/** A file as the tests hand it to a page. */
export interface TestFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

function pngChunk(kind: string, data: Buffer) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(kind, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/**
 * EXIF that says where a photo was taken, as a phone's does: a GPS directory
 * with a latitude. Glint only looks for one, so the numbers aren't there.
 */
function exifWithLocation() {
  const b = Buffer.alloc(44);
  b.write('II*\0', 0, 'latin1');
  b.writeUInt32LE(8, 4);
  // The first directory: one entry, where the GPS directory is.
  b.writeUInt16LE(1, 8);
  b.writeUInt16LE(0x8825, 10);
  b.writeUInt16LE(4, 12);
  b.writeUInt32LE(1, 14);
  b.writeUInt32LE(26, 18);
  // The GPS directory: one entry, the latitude.
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(0x0002, 28);
  b.writeUInt16LE(5, 30);
  b.writeUInt32LE(3, 32);
  return b;
}

/** A PNG of one color. Located, it says where it was taken, as photos from phones do. */
export function png(
  name: string,
  width: number,
  height: number,
  { color = [0x1e, 0x88, 0xe5], located = false }: { color?: [number, number, number]; located?: boolean } = {},
): TestFile {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // 8 bits a channel, in color, without transparency.
  header.writeUInt8(8, 8);
  header.writeUInt8(2, 9);
  const line = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => color).flat())]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => line)));
  const buffer = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    ...(located ? [pngChunk('eXIf', exifWithLocation())] : []),
    pngChunk('IDAT', pixels),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return { name, mimeType: 'image/png', buffer };
}

/** The smallest GIF: one pixel. */
export const gif = (name: string): TestFile => ({
  name,
  mimeType: 'image/gif',
  buffer: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
});

/** An SVG, which can hold scripts, under any name. */
export const svg = (name: string): TestFile => ({
  name,
  mimeType: 'image/svg+xml',
  buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>'),
});

/** The start of a HEIC photo, as an iPhone takes them. */
export const heic = (name: string): TestFile => ({
  name,
  mimeType: 'image/heic',
  buffer: Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic\0\0\0\0mif1heic', 'latin1')]),
});

type InPage = { name: string; type: string; bytes: number[] };
const inPage = (files: TestFile[]): InPage[] =>
  files.map((f) => ({ name: f.name, type: f.mimeType, bytes: [...f.buffer] }));

/** Drags files over the middle of an element, as from the desktop, without letting go. */
export async function dragFilesOver(target: Locator, ...files: TestFile[]) {
  const box = (await target.boundingBox())!;
  const transfer = await target.page().evaluateHandle((files: InPage[]) => {
    const data = new DataTransfer();
    for (const f of files) {
      data.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
    }
    return data;
  }, inPage(files));
  const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
  for (const type of ['dragenter', 'dragover']) {
    await target.dispatchEvent(type, { dataTransfer: transfer, ...at });
  }
  return { drop: () => target.dispatchEvent('drop', { dataTransfer: transfer, ...at }) };
}

/** Drops files onto the middle of an element, as dragging them from the desktop does. */
export async function dropFiles(target: Locator, ...files: TestFile[]) {
  await (await dragFilesOver(target, ...files)).drop();
}

/** Pastes files into what has the keyboard, as pasting a copied image or screenshot does. */
export async function pasteFiles(page: Page, ...files: TestFile[]) {
  await page.evaluate((files: InPage[]) => {
    const data = new DataTransfer();
    for (const f of files) {
      data.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
    }
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, inPage(files));
}

/** Whether an image has loaded and been drawn, rather than failed. */
export const loaded = (img: Locator) => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0);
