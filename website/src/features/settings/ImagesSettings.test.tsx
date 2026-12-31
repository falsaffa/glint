import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { renderRoutes } from '../../test-utils';
import { bytesInWords, corsRule, ImagesSettings } from './ImagesSettings';

const api = vi.hoisted(() => ({
  getImageSettings: vi.fn(),
  updateImageSettings: vi.fn(),
  startImageCheck: vi.fn(),
  finishImageCheck: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ settingsClient: api }));

const settings = (more: object = {}) => ({
  available: true,
  throughGlint: true,
  count: 3n,
  bytes: 2_450_000n,
  bucketOrigin: 'https://images.example.com',
  glintOrigin: 'https://glint.example.com',
  ...more,
});

/** Images in tests load, or fail to, as each test says. */
let imagesLoad = true;
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_: string) {
    setTimeout(() => (imagesLoad ? this.onload?.() : this.onerror?.()));
  }
}

beforeEach(() => {
  imagesLoad = true;
  vi.stubGlobal('Image', FakeImage);
  api.getImageSettings.mockReset().mockResolvedValue({ settings: settings() });
  api.updateImageSettings.mockReset().mockImplementation(({ throughGlint }) => Promise.resolve({ settings: settings({ throughGlint }) }));
  api.startImageCheck.mockReset().mockResolvedValue({
    checkId: 'c1',
    uploadUrl: 'https://images.example.com/checks/c1?signed',
    loadUrl: 'https://images.example.com/checks/c1?signed-get',
    checkBytes: new Uint8Array([1, 2, 3]),
  });
  api.finishImageCheck.mockReset().mockResolvedValue({ arrived: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const show = () => renderRoutes([{ path: '/', element: <ImagesSettings /> }], '/');

test('sizes read as people say them', () => {
  expect(bytesInWords(0)).toBe('0 bytes');
  expect(bytesInWords(1)).toBe('1 byte');
  expect(bytesInWords(999)).toBe('999 bytes');
  expect(bytesInWords(2_450_000)).toBe('2.5 MB');
  expect(bytesInWords(12_400_000)).toBe('12 MB');
  expect(JSON.parse(corsRule('https://glint.example.com'))).toEqual([
    { AllowedOrigins: ['https://glint.example.com'], AllowedMethods: ['GET', 'PUT'], AllowedHeaders: ['*'], MaxAgeSeconds: 3600 },
  ]);
});

test('without a bucket, it says what to set', async () => {
  api.getImageSettings.mockResolvedValue({ settings: { available: false } });
  show();
  expect(await screen.findByText(/Glint has no image bucket.*GLINT_IMAGE_BUCKET_ENDPOINT/)).toBeTruthy();
  expect(screen.queryByRole('radio')).toBeNull();
});

test('when Glint’s environment decides, there’s nothing to choose', async () => {
  api.getImageSettings.mockResolvedValue({ settings: settings({ throughGlintAlways: true }) });
  show();
  expect(await screen.findByText('3 images take 2.5 MB in the bucket.')).toBeTruthy();
  expect(screen.getByText(/always travel through Glint here, since GLINT_IMAGES_THROUGH_GLINT is set/)).toBeTruthy();
  expect(screen.queryByRole('radio')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check' })).toBeNull();
});

test('images go directly only once the bucket is found to take them from this page', async () => {
  const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  vi.stubGlobal('fetch', fetch);
  show();
  expect(await screen.findByText('3 images take 2.5 MB in the bucket.')).toBeTruthy();
  expect((screen.getByRole('radio', { name: 'Through Glint' }) as HTMLInputElement).checked).toBe(true);

  // Without a CORS rule, the browser can't send to the bucket, so nothing changes.
  fireEvent.click(screen.getByRole('radio', { name: 'Directly from the bucket' }));
  expect(await screen.findByText('The bucket doesn’t work directly yet')).toBeTruthy();
  expect(screen.getByText(/didn’t take a file sent from this page/)).toBeTruthy();
  expect(screen.getByText(/lets pages at https:\/\/glint.example.com.*Until then, images go through Glint\./)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Copy the rule' })).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith('https://images.example.com/checks/c1?signed', expect.objectContaining({ method: 'PUT' }));
  expect(api.finishImageCheck).toHaveBeenCalledWith({ checkId: 'c1' });
  expect(api.updateImageSettings).not.toHaveBeenCalled();
  expect((screen.getByRole('radio', { name: 'Through Glint' }) as HTMLInputElement).checked).toBe(true);

  // With it, the check passes and the choice is saved.
  fetch.mockResolvedValue({ ok: true, status: 200 });
  fireEvent.click(screen.getByRole('radio', { name: 'Directly from the bucket' }));
  expect(await screen.findByText('The bucket works directly')).toBeTruthy();
  await waitFor(() => expect(api.updateImageSettings).toHaveBeenCalledWith({ throughGlint: false }));
  await waitFor(() => expect((screen.getByRole('radio', { name: 'Directly from the bucket' }) as HTMLInputElement).checked).toBe(true));

  // Going back through Glint needs no check.
  api.startImageCheck.mockClear();
  fireEvent.click(screen.getByRole('radio', { name: 'Through Glint' }));
  await waitFor(() => expect(api.updateImageSettings).toHaveBeenLastCalledWith({ throughGlint: true }));
  expect(api.startImageCheck).not.toHaveBeenCalled();
});

test('a check says which part failed: loading back, or arriving', async () => {
  api.getImageSettings.mockResolvedValue({ settings: settings({ throughGlint: false }) });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 }));
  imagesLoad = false;
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Check' }));
  expect(await screen.findByText(/took the file, but didn’t send it back/)).toBeTruthy();
  expect(screen.getByText(/Until then, choose Through Glint, or images won’t upload or load\./)).toBeTruthy();

  imagesLoad = true;
  api.finishImageCheck.mockResolvedValue({ arrived: false });
  fireEvent.click(screen.getByRole('button', { name: 'Check' }));
  expect(await screen.findByText(/Glint couldn’t find it there/)).toBeTruthy();
});
