import { fromJson } from '@bufbuild/protobuf';
import { ConnectError } from '@connectrpc/connect';
import { notifications } from '@mantine/notifications';

import { documentClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { FinishDocumentImageResponseSchema } from '../../gen/glint/v1/document_pb';
import type { AppDispatch } from '../../store';
import {
  imageFromMessage,
  uploadFailed,
  uploadFinished,
  uploadProgressed,
  uploadStarted,
  type DocumentImage,
  type ImageUploads,
} from './documentSlice';

/** How many bytes kindOf reads from the start of a file. */
const headLength = 1024;

const startsWith = (head: Uint8Array, bytes: number[], at = 0) => bytes.every((b, i) => head[at + i] === b);
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const heifBrands = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs', 'mif1', 'msf1']);

/**
 * Why a file isn't an image Glint keeps, told from its first bytes, whatever
 * its name says, as the server tells it: or null for PNG, JPEG, GIF, or WebP.
 * The server checks again: this only saves sending a file that's refused.
 */
export function refusalOf(head: Uint8Array): string | null {
  if (
    startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ||
    startsWith(head, [0xff, 0xd8, 0xff]) ||
    startsWith(head, ascii('GIF87a')) ||
    startsWith(head, ascii('GIF89a')) ||
    (startsWith(head, ascii('RIFF')) && startsWith(head, ascii('WEBP'), 8))
  ) {
    return null;
  }
  if (head.length === 0) {
    return 'This file is empty.';
  }
  if (startsWith(head, ascii('ftyp'), 4) && heifBrands.has(String.fromCharCode(...head.slice(8, 12)))) {
    return (
      'HEIC photos aren’t accepted, since most browsers can’t show them. Open it in Photos or Preview, choose ' +
      'File › Export, and pick JPEG. Dragging a photo out of Photos, or sharing it, converts it too.'
    );
  }
  if (new TextDecoder().decode(head.slice(0, headLength)).toLowerCase().includes('<svg')) {
    return 'SVG images aren’t accepted, since they can hold scripts. Save it as a PNG, and add that.';
  }
  return 'Glint takes PNG, JPEG, GIF, and WebP images, and this file isn’t one of them.';
}

/** Why a file can't be added, or null if it can be sent. */
export async function refusalOfFile(file: File): Promise<string | null> {
  return refusalOf(new Uint8Array(await file.slice(0, headLength).arrayBuffer()));
}

/** The files being uploaded and those that failed, by their uploads' keys, for Try again. */
const files = new Map<string, File>();

/** Where to keep that a person was told photos keep where they were taken, so they're told once. */
const toldOfLocations = 'glint.toldOfPhotoLocations';

function tellOfLocation() {
  try {
    if (localStorage.getItem(toldOfLocations)) {
      return;
    }
    localStorage.setItem(toldOfLocations, '1');
  } catch {
    // Without storage, saying it each time is better than never.
  }
  notifications.show({
    title: 'This photo says where it was taken',
    message: 'Anyone who can open the document can see it.',
    autoClose: false,
  });
}

/** Said when the bucket doesn't take a file from this page, most often for want of a CORS rule. */
const bucketRefused =
  'The image bucket didn’t take the image from this page. An Admin can try it with Check in Settings › Content.';

/** Sends a file with its progress, as fetch can't say how much it has sent. */
function send(
  method: string,
  url: string,
  file: File,
  onProgress: (part: number) => void,
): Promise<{ status: number; text: string } | null> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(event.loaded / event.total);
      }
    };
    xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText });
    // The browser says nothing of why, such as a bucket that refuses this page.
    xhr.onerror = () => resolve(null);
    xhr.onabort = () => resolve(null);
    xhr.send(file);
  });
}

/** Straight to the bucket, through a link Glint signs for one image, then checked by Glint. */
async function sendDirectly(documentId: string, file: File, onProgress: (part: number) => void) {
  const { imageId, uploadUrl } = await documentClient.startDocumentImage({ documentId, fileName: file.name });
  const sent = await send('PUT', uploadUrl, file, onProgress);
  if (!sent || sent.status < 200 || sent.status >= 300) {
    throw new Error(bucketRefused);
  }
  return documentClient.finishDocumentImage({ documentId, imageId });
}

/** Through Glint, which checks it and passes it on to the bucket. */
async function sendThroughGlint(documentId: string, file: File, onProgress: (part: number) => void) {
  const query = new URLSearchParams({ document: documentId, name: file.name });
  const sent = await send('POST', `/images?${query}`, file, onProgress);
  if (!sent) {
    throw new Error('The image couldn’t be sent to Glint. Check your connection, and try again.');
  }
  let body: unknown = null;
  try {
    body = JSON.parse(sent.text);
  } catch {
    // Said below.
  }
  if (sent.status !== 200) {
    const message = (body as { message?: unknown } | null)?.message;
    throw new Error(typeof message === 'string' ? message : 'The image couldn’t be uploaded. Try again.');
  }
  return fromJson(FinishDocumentImageResponseSchema, body as never);
}

async function run(dispatch: AppDispatch, key: string, documentId: string, file: File, how: ImageUploads) {
  dispatch(uploadStarted({ key, documentId, name: file.name }));
  const onProgress = (progress: number) => dispatch(uploadProgressed({ key, progress }));
  let image: DocumentImage;
  try {
    const done = how.throughGlint
      ? await sendThroughGlint(documentId, file, onProgress)
      : await sendDirectly(documentId, file, onProgress);
    image = imageFromMessage(done.image!);
    if (done.hasLocation) {
      tellOfLocation();
    }
  } catch (error) {
    const message = error instanceof ConnectError || !(error instanceof Error) ? errorMessage(error) : error.message;
    dispatch(uploadFailed({ key, message }));
    return;
  }
  files.delete(key);
  dispatch(uploadFinished({ key, image }));
}

/** Starts uploading a file as an image of the document, and returns the upload's key. */
export function startUpload(dispatch: AppDispatch, documentId: string, file: File, how: ImageUploads): string {
  const key = crypto.randomUUID();
  files.set(key, file);
  void run(dispatch, key, documentId, file, how);
  return key;
}

/** Whether a failed upload's file is still at hand, to try again. */
export const canRetry = (key: string) => files.has(key);

/** Sends a failed upload's file again. */
export function retryUpload(dispatch: AppDispatch, key: string, documentId: string, how: ImageUploads) {
  const file = files.get(key);
  if (file) {
    void run(dispatch, key, documentId, file, how);
  }
}
