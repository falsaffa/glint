import { Box, Button, Group, Paper, Progress, Stack, Text } from '@mantine/core';
import { useState, type ReactNode } from 'react';

import { useAppDispatch, useAppSelector } from '../../store';
import { resolveUpload, type ImageFigure as Figure } from './documentSlice';
import { FigureCaption, openBelow } from './FigureCaption';
import { canRetry, retryUpload } from './uploads';

/** The tallest an image alone in its row shows. */
export const maxImageHeight = 800;

/** Where an image loads from: always Glint, which checks access and sends it or the way to it. */
export const imageAddress = (id: string) => `/images/${encodeURIComponent(id)}`;

interface Props {
  figure: Figure;
  /** The row's height, which the image fits inside whole, or null for one alone in its row, which shows whole. */
  height: number | null;
  /** While editing: the editor for its caption, or null while it has none. Reading, the caption shows as written. */
  caption?: ReactNode;
  /** While editing, over the image, such as a mark that it needs a description. */
  marker?: ReactNode;
  /** While editing: takes the image out, such as one that didn't upload. */
  onRemove?: () => void;
}

/** Why an image didn't load, as asking Glint again tells: it's gone from the bucket, or can't be reached now. */
type Failure = 'missing' | 'unavailable';

/**
 * An image in a document, then its caption. Alone in its row, it's as wide as
 * the row lets it be, at most 800px high, and never larger than its own size.
 * Beside another figure, it fits whole inside the row's height. It's never
 * cropped or stretched. With a caption, a border runs around the image and
 * its caption, as for a chart. While it's uploading it shows how far it's
 * got, since a preview would need the page to load images from elsewhere.
 */
export function ImageFigure({ figure: given, height, caption, marker, onRemove }: Props) {
  const upload = useAppSelector((s) => (given.upload ? s.document.uploads[given.upload] : undefined));
  const how = useAppSelector((s) => s.document.imageUploads);
  const dispatch = useAppDispatch();
  const figure = resolveUpload(given, upload);
  const { image } = figure;
  // Kept with the image it's for, so that a new one, such as an upload finishing, may load.
  const [failed, setFailed] = useState<{ id: string; why: Failure } | null>(null);
  const failure = failed?.id === image.id ? failed.why : null;
  const captioned = caption === undefined ? image.caption !== '' : caption !== null;
  const framed = captioned ? openBelow : undefined;
  // As wide as it can be, but no taller than the most, and never larger than it is.
  const width =
    image.width && image.height
      ? `min(100%, ${image.width}px, ${(maxImageHeight * image.width) / image.height}px)`
      : '100%';

  const onError = () => {
    // The image's own answer can't be read, so Glint is asked whether it's there.
    void fetch(imageAddress(image.id), { method: 'HEAD' })
      .then((res) => res.status)
      .catch(() => 0)
      .then((status) => setFailed({ id: image.id, why: status === 404 ? 'missing' : 'unavailable' }));
  };

  const box = (children: ReactNode) => (
    <Paper
      withBorder
      p="md"
      h={height ?? undefined}
      mih={height ?? 160}
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', ...framed }}
    >
      {children}
    </Paper>
  );

  let body: ReactNode;
  if (figure.upload && upload?.kind === 'sending') {
    body = box(
      <Stack gap="xs" w="100%" maw={360} role="status" aria-label={`Uploading ${upload.name}`}>
        <Text size="sm" truncate="end" title={upload.name}>
          Uploading {upload.name}
        </Text>
        <Progress value={upload.progress * 100} aria-label="How much is sent" />
      </Stack>,
    );
  } else if (figure.upload) {
    const why = upload?.kind === 'failed' ? upload.message : 'This image wasn’t uploaded. Add it again.';
    body = box(
      <Stack gap="xs" align="center" maw={420} role="alert">
        <Text size="sm" fw={600} ta="center">
          {upload ? `${upload.name} didn’t upload` : 'The image didn’t upload'}
        </Text>
        <Text size="sm" c="dimmed" ta="center">
          {why}
        </Text>
        <Group gap="xs">
          {upload && figure.upload && canRetry(figure.upload) && (
            <Button
              size="xs"
              variant="default"
              onClick={() => retryUpload(dispatch, figure.upload!, upload.documentId, how)}
            >
              Try again
            </Button>
          )}
          {onRemove && (
            <Button size="xs" variant="subtle" color="red" onClick={onRemove}>
              Remove
            </Button>
          )}
        </Group>
      </Stack>,
    );
  } else if (failure) {
    body = box(
      <Stack gap={4} align="center" maw={420}>
        <Text size="sm" fw={600} ta="center">
          {failure === 'missing' ? 'This image is missing' : 'This image can’t be loaded right now'}
        </Text>
        {image.description && (
          <Text size="sm" c="dimmed" ta="center">
            {image.description}
          </Text>
        )}
      </Stack>,
    );
  } else if (height === null) {
    const img = (
      <img
        className="glint-image"
        src={imageAddress(image.id)}
        alt={image.description}
        width={image.width || undefined}
        height={image.height || undefined}
        loading="lazy"
        onError={onError}
        style={{
          display: 'block',
          width: captioned ? '100%' : width,
          height: 'auto',
          aspectRatio: image.width && image.height ? `${image.width} / ${image.height}` : undefined,
          // Framed, the frame's corners round it.
          borderRadius: captioned ? undefined : 'var(--mantine-radius-md)',
        }}
      />
    );
    body = captioned ? (
      <Paper withBorder style={{ overflow: 'hidden', ...framed }}>
        {img}
      </Paper>
    ) : (
      <Box style={{ display: 'flex', justifyContent: 'center' }}>{img}</Box>
    );
  } else {
    const img = (
      <img
        className="glint-image"
        src={imageAddress(image.id)}
        alt={image.description}
        loading="lazy"
        onError={onError}
        style={{
          display: 'block',
          maxWidth: '100%',
          maxHeight: '100%',
          borderRadius: captioned ? undefined : 'var(--mantine-radius-md)',
        }}
      />
    );
    const fitted = { display: 'flex', alignItems: 'center', justifyContent: 'center' } as const;
    body = captioned ? (
      <Paper withBorder h={height} style={{ ...fitted, overflow: 'hidden', ...framed }}>
        {img}
      </Paper>
    ) : (
      <Box h={height} style={fitted}>
        {img}
      </Box>
    );
  }

  return (
    <Box
      component="figure"
      m={0}
      pos="relative"
      data-image-id={image.id}
      data-captioned={captioned || undefined}
      // Alone in its row, with its caption, the frame is as wide as the image: a loaded one, not one that failed.
      w={captioned && height === null && !figure.upload && !failure ? width : undefined}
      mx={captioned && height === null ? 'auto' : undefined}
    >
      {marker}
      {body}
      {captioned && <FigureCaption text={image.caption}>{caption ?? undefined}</FigureCaption>}
    </Box>
  );
}
