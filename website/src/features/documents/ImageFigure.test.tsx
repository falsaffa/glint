import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { uploadFailed, uploadingImage, uploadProgressed, uploadStarted, type ImageFigure as Figure } from './documentSlice';
import { ImageFigure } from './ImageFigure';

vi.mock('../../api/clients', () => ({ documentClient: {} }));

afterEach(() => {
  vi.unstubAllGlobals();
});

const image: Figure = {
  kind: 'image',
  image: { id: 'i1', description: 'Stores on a map', caption: 'Our *stores*', width: 1600, height: 1200, size: 1000, namedByFile: false },
};

const show = (figure: Figure, store = createStore(), onRemove?: () => void) =>
  renderRoutes([{ path: '/', element: <ImageFigure figure={figure} height={null} onRemove={onRemove} /> }], '/', store);

test('an image loads from Glint, described for those who can’t see it, no larger than it is', () => {
  show({ ...image, image: { ...image.image, caption: '' } });
  const img = screen.getByRole('img', { name: 'Stores on a map' });
  expect(img.getAttribute('src')).toBe('/images/i1');
  // No larger than it is, nor taller than 800px: 800 × 1600 / 1200.
  expect(img.style.width).toMatch(/^min\(100%, .*1066\.6+7?px\)$/);
  expect(document.querySelector('figcaption')).toBeNull();
});

test('a caption is inside a frame around the image, as wide as the image', async () => {
  show(image);
  const img = screen.getByRole('img', { name: 'Stores on a map' });
  const figure = img.closest('figure')!;
  expect(figure.getAttribute('data-captioned')).toBe('true');
  expect(figure.style.width).toMatch(/^min\(100%, .*1066\.6+7?px\)$/);
  expect(img.style.width).toBe('100%');
  const caption = figure.querySelector('figcaption')!;
  expect(caption.parentElement).toBe(figure);
  expect(caption.style.borderTopWidth).toBe('0px');
  expect((await screen.findByText('stores')).closest('figcaption')).toBe(caption);
});

test('an image that doesn’t load says whether it’s gone, keeping its description', async () => {
  const fetch = vi.fn().mockResolvedValue({ status: 404 });
  vi.stubGlobal('fetch', fetch);
  show(image);
  fireEvent.error(screen.getByRole('img'));
  expect(await screen.findByText('This image is missing')).toBeTruthy();
  expect(screen.getByText('Stores on a map')).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith('/images/i1', { method: 'HEAD' });
});

test('an image that can’t be reached says so, not that it’s gone', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
  show(image);
  fireEvent.error(screen.getByRole('img'));
  expect(await screen.findByText('This image can’t be loaded right now')).toBeTruthy();
});

test('an upload shows how far it’s got, and one that failed says why and can be taken out', () => {
  const store = createStore();
  store.dispatch(uploadStarted({ key: 'k1', documentId: 'd1', name: 'map.png' }));
  store.dispatch(uploadProgressed({ key: 'k1', progress: 0.25 }));
  const onRemove = vi.fn();
  show(uploadingImage('k1', 'map.png'), store, onRemove);
  expect(screen.getByRole('status', { name: 'Uploading map.png' })).toBeTruthy();
  expect(screen.getByRole('progressbar', { name: 'How much is sent' }).getAttribute('aria-valuenow')).toBe('25');
  expect(screen.queryByRole('img')).toBeNull();

  act(() => {
    store.dispatch(uploadFailed({ key: 'k1', message: 'The image bucket couldn’t be reached.' }));
  });
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toContain('map.png didn’t upload');
  expect(alert.textContent).toContain('The image bucket couldn’t be reached.');
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(onRemove).toHaveBeenCalled();
});
