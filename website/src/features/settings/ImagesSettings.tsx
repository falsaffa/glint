import { Button, Code, CopyButton, Group, Loader, Radio, Stack, Table, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';

import { settingsClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { ImageSettings } from '../../gen/glint/v1/settings_pb';
import { Callout } from '../../components/Callout';

/** A number of bytes as people say it, such as 12.4 MB. */
export function bytesInWords(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes;
  let unit = 0;
  while (n >= 1000 && unit < units.length - 1) {
    n /= 1000;
    unit++;
  }
  if (unit === 0) {
    return bytes === 1 ? '1 byte' : `${bytes} bytes`;
  }
  return `${n.toLocaleString(undefined, { maximumFractionDigits: n < 10 ? 1 : 0 })} ${units[unit]}`;
}

/** The rule a bucket needs to take uploads from Glint's pages and send images back to them. */
export const corsRule = (glintOrigin: string) =>
  JSON.stringify(
    [{ AllowedOrigins: [glintOrigin], AllowedMethods: ['GET', 'PUT'], AllowedHeaders: ['*'], MaxAgeSeconds: 3600 }],
    null,
    2,
  );

/** What a check found: that the bucket takes uploads and sends images to this browser, or which it refused. */
export type CheckResult = { ok: true } | { ok: false; failed: 'upload' | 'load' | 'arrival'; message?: string };

/**
 * Tries sending a small image from this browser straight to the bucket, and
 * loading it back, as images directly from the bucket do. Glint then says
 * whether it arrived, and removes it.
 */
export async function checkBucket(): Promise<CheckResult> {
  const { checkId, uploadUrl, loadUrl, checkBytes } = await settingsClient.startImageCheck({});
  let result: CheckResult = { ok: true };
  try {
    const sent = await fetch(uploadUrl, { method: 'PUT', body: new Blob([checkBytes as BlobPart], { type: 'image/png' }) });
    if (!sent.ok) {
      result = { ok: false, failed: 'upload', message: `The bucket answered ${sent.status}.` };
    }
  } catch {
    // The browser keeps why to itself: most often, the bucket has no CORS rule for Glint.
    result = { ok: false, failed: 'upload' };
  }
  if (result.ok) {
    const loaded = await new Promise<boolean>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = loadUrl;
    });
    if (!loaded) {
      result = { ok: false, failed: 'load' };
    }
  }
  const { arrived } = await settingsClient.finishImageCheck({ checkId });
  if (result.ok && !arrived) {
    result = { ok: false, failed: 'arrival' };
  }
  return result;
}

const failures: Record<Exclude<CheckResult, { ok: true }>['failed'], string> = {
  upload: 'The bucket didn’t take a file sent from this page.',
  load: 'The bucket took the file, but didn’t send it back to this page as an image.',
  arrival: 'The bucket said it took the file, but Glint couldn’t find it there.',
};

/**
 * Images in Settings › Content: whether Glint has a bucket, how many images
 * it holds, and how they travel, with what each way costs. Images go
 * directly between browsers and the bucket only once Check has found that
 * the bucket lets them. Glint's environment can also decide, and then there's
 * nothing to choose.
 */
export function ImagesSettings() {
  const [settings, setSettings] = useState<ImageSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [check, setCheck] = useState<CheckResult | null>(null);

  useEffect(() => {
    settingsClient.getImageSettings({}).then(
      (res) => setSettings(res.settings ?? null),
      (failure: unknown) => setError(errorMessage(failure)),
    );
  }, []);

  const save = async (throughGlint: boolean) => {
    setSaving(true);
    setError(null);
    try {
      const res = await settingsClient.updateImageSettings({ throughGlint });
      setSettings(res.settings ?? null);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  };

  /** Checks the bucket, and returns whether it passed. */
  const runCheck = async () => {
    setChecking(true);
    setCheck(null);
    setError(null);
    try {
      const result = await checkBucket();
      setCheck(result);
      return result.ok;
    } catch (failure) {
      setError(errorMessage(failure));
      return false;
    } finally {
      setChecking(false);
    }
  };

  const choose = async (value: string) => {
    if (value === 'glint') {
      setCheck(null);
      await save(true);
    } else if (await runCheck()) {
      // Only once the bucket is known to take browsers.
      await save(false);
    }
  };

  const heading = <Title order={4}>Images in documents</Title>;
  if (!settings) {
    return (
      <Stack>
        {heading}
        {error ? <Callout kind="error">{error}</Callout> : <Loader size="sm" aria-label="Loading image settings" />}
      </Stack>
    );
  }
  if (!settings.available) {
    return (
      <Stack>
        {heading}
        <Text size="sm" c="dimmed">
          Glint has no image bucket, so documents have no images. To add one, set GLINT_IMAGE_BUCKET_ENDPOINT,
          GLINT_IMAGE_BUCKET, GLINT_IMAGE_BUCKET_REGION, GLINT_IMAGE_BUCKET_KEY_ID, and GLINT_IMAGE_BUCKET_SECRET in
          its environment.
        </Text>
      </Stack>
    );
  }

  const count = Number(settings.count);
  const usage = (
    <Text size="sm">
      {count === 0
        ? 'There are no images yet.'
        : `${count === 1 ? '1 image takes' : `${count.toLocaleString()} images take`} ${bytesInWords(Number(settings.bytes))} in the bucket.`}
    </Text>
  );
  if (settings.throughGlintAlways) {
    return (
      <Stack>
        {heading}
        {usage}
        <Text size="sm" c="dimmed">
          Images always travel through Glint here, since GLINT_IMAGES_THROUGH_GLINT is set in its environment.
        </Text>
      </Stack>
    );
  }
  return (
    <Stack>
      {heading}
      {usage}
      {error && <Callout kind="error">{error}</Callout>}
      <Radio.Group
        label="How images travel"
        value={settings.throughGlint ? 'glint' : 'bucket'}
        onChange={(value) => void choose(value)}
      >
        <Stack gap="xs" mt="xs">
          <Radio value="bucket" label="Directly from the bucket" disabled={checking || saving} />
          <Radio value="glint" label="Through Glint" disabled={checking || saving} />
        </Stack>
      </Radio.Group>
      <Table aria-label="What each way costs" withTableBorder>
        <Table.Thead>
          <Table.Tr>
            <Table.Th />
            <Table.Th>Directly from the bucket</Table.Th>
            <Table.Th>Through Glint</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {[
            [
              'Image traffic',
              'Between the browser and the bucket. Glint only signs links',
              'All of it passes through Glint, up and down, which adds to its traffic and its host’s bill',
            ],
            ['Speed', 'As fast as the bucket, or the CDN in front of it', 'As fast as Glint’s host'],
            ['The bucket needs', 'To accept uploads from Glint’s address (CORS)', 'Nothing beyond Glint’s key'],
            [
              'The website’s Content-Security-Policy',
              'Allows the bucket’s address for images and uploads',
              'Unchanged',
            ],
          ].map(([what, bucket, glint]) => (
            <Table.Tr key={what}>
              <Table.Th>{what}</Table.Th>
              <Table.Td>{bucket}</Table.Td>
              <Table.Td>{glint}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <Group gap="sm">
        <Button variant="default" onClick={() => void runCheck()} loading={checking}>
          Check
        </Button>
        <Text size="sm" c="dimmed">
          Tries an upload to the bucket and a load from it, from this browser.
        </Text>
      </Group>
      {check?.ok && (
        <Callout kind="success" title="The bucket works directly">
          It took an image from this page, and sent it back.
        </Callout>
      )}
      {check && !check.ok && (
        <Callout kind="error" title="The bucket doesn’t work directly yet">
          <Stack gap="xs">
            <Text size="sm">
              {failures[check.failed]} {check.message}
            </Text>
            <Text size="sm">
              For images to travel directly, the bucket needs this CORS rule, which lets pages at {settings.glintOrigin}{' '}
              send it images and load them.{' '}
              {settings.throughGlint
                ? 'Until then, images go through Glint.'
                : 'Until then, choose Through Glint, or images won’t upload or load.'}
            </Text>
            <Code block>{corsRule(settings.glintOrigin)}</Code>
            <CopyButton value={corsRule(settings.glintOrigin)}>
              {({ copied, copy }) => (
                <Button size="xs" variant="default" onClick={copy} w="fit-content">
                  {copied ? 'Copied' : 'Copy the rule'}
                </Button>
              )}
            </CopyButton>
          </Stack>
        </Callout>
      )}
    </Stack>
  );
}
