import {
  Button,
  Group,
  List,
  Loader,
  Modal,
  Radio,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Text,
  Title,
  useComputedColorScheme,
} from '@mantine/core';
import { useEffect, useMemo, useState } from 'react';
import { useBlocker } from 'react-router';

import { chartClient, settingsClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { colorWarnings } from '../../charts/colorWarnings';
import { maxSeries } from '../../charts/resolve';
import { suggestColor } from '../../charts/suggestColor';
import {
  colorsFrom,
  addColor,
  chartThemes,
  glintColors,
  glintSet,
  modes,
  removeColor,
  separateModes,
  themesFor,
  type ChartColors,
  type ColorSet,
  type Mode,
} from '../../charts/theme';
import { Callout } from '../../components/Callout';
import { useAppDispatch } from '../../store';
import { chartColorsSaved } from '../session/chartColorsSlice';
import { ColorField, isHex } from './ColorField';
import { ColorPreview } from './ColorPreview';

const same = (a: ChartColors, b: ChartColors) => JSON.stringify(a) === JSON.stringify(b);

/** The same colors, with any that are still being typed left as Glint's. */
function finished(colors: ChartColors): ChartColors {
  const finish = (color: string) => (isHex(color) ? color : '');
  const finishSet = (set: ColorSet): ColorSet => ({
    palette: set.palette.map(finish),
    positive: finish(set.positive),
    negative: finish(set.negative),
  });
  return { light: finishSet(colors.light), dark: colors.dark && finishSet(colors.dark) };
}

/** Whether every color can be saved. Only those Glint has a color for can be empty. */
const complete = ({ light, dark }: ChartColors) =>
  [light, ...(dark ? [dark] : [])].every(
    ({ palette, positive, negative }) =>
      palette.every((color, i) => isHex(color) || (color === '' && i < glintSet.palette.length)) &&
      [positive, negative].every((color) => color === '' || isHex(color)),
  );

/** Settings › Charts: the colors of every chart that doesn't set its own. */
export function ChartsTab() {
  const dispatch = useAppDispatch();
  const pageMode = useComputedColorScheme('light');
  const [saved, setSaved] = useState<ChartColors | null>(null);
  const [draft, setDraft] = useState<ChartColors>(glintColors);
  const [mode, setMode] = useState<Mode>(pageMode);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    chartClient.getChartColors({}).then(
      (res) => {
        const colors = colorsFrom(res.colors);
        setSaved(colors);
        setDraft(colors);
      },
      (failure: unknown) => setError(errorMessage(failure)),
    );
  }, []);

  const drawn = useMemo(() => finished(draft), [draft]);
  const warnings = useMemo(() => colorWarnings(drawn), [drawn]);
  const themes = useMemo(() => themesFor(drawn), [drawn]);
  const changed = saved !== null && !same(saved, draft);

  if (saved === null) {
    return error ? <Callout kind="error">{error}</Callout> : <Loader aria-label="Loading chart colors" />;
  }

  // With separate colors, the fields show those of the mode being previewed.
  const edited: Mode = draft.dark && mode === 'dark' ? 'dark' : 'light';
  const colors = draft[edited] ?? draft.light;
  const change = (part: Partial<ColorSet>) => setDraft({ ...draft, [edited]: { ...colors, ...part } });

  /** What Glint does to a color to keep it visible, when it looks after both modes. */
  const note = (own: string, shown: (mode: Mode) => string) => {
    if (draft.dark || !isHex(own)) {
      return undefined;
    }
    const adjusted = modes.filter((item) => shown(item).toLowerCase() !== own.toLowerCase());
    const notes = adjusted.map((item) => (item === 'light' ? 'Darker in light mode' : 'Lighter in dark mode'));
    return notes.length > 0 ? notes.join('. ') : undefined;
  };

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await settingsClient.updateChartColors({ colors: { light: draft.light, dark: draft.dark ?? undefined } });
      setSaved(draft);
      // Charts on other pages follow at once.
      dispatch(chartColorsSaved(draft));
    } catch (failure) {
      setError(errorMessage(failure));
    }
    setSaving(false);
  }

  return (
    <Stack maw={960}>
      <div>
        <Title order={3} size="h4">
          Chart colors
        </Title>
        <Text size="sm" c="dimmed">
          Used by every chart that doesn’t set its own colors, saved ones included.
        </Text>
      </div>

      <Radio.Group
        label="Light and dark mode"
        value={draft.dark ? 'separate' : 'same'}
        onChange={(value) => setDraft(value === 'separate' ? separateModes(drawn) : { ...draft, dark: null })}
      >
        <Stack gap="xs" mt="xs">
          <Radio
            value="same"
            disabled={saving}
            label="Same colors, adjusted by Glint"
            description="Glint darkens or lightens a color only in a mode where it would be hard to see."
          />
          <Radio
            value="separate"
            disabled={saving}
            label="Choose each"
            description="Light and dark mode have their own colors, used exactly as chosen."
          />
        </Stack>
      </Radio.Group>

      {draft.dark && <ModeSwitch label="Colors for" mode={mode} onChange={setMode} />}
      <SimpleGrid cols={{ base: 2, sm: 4 }}>
        {colors.palette.map((color, i) => (
          <ColorField
            key={i}
            label={`Color ${i + 1}`}
            value={color}
            own={chartThemes[edited].palette[i]}
            onRemove={i < glintSet.palette.length ? undefined : () => setDraft(removeColor(draft, i))}
            note={note(color, (item) => themes[item].palette[i]!)}
            disabled={saving}
            onChange={(next) => change({ palette: colors.palette.with(i, next) })}
          />
        ))}
      </SimpleGrid>
      {colors.palette.length < maxSeries && (
        <Group gap="sm">
          <Button
            variant="default"
            size="xs"
            disabled={saving}
            onClick={() => setDraft(addColor(draft, suggestColor(themes)))}
          >
            Add a color
          </Button>
          <Text size="sm" c="dimmed">
            Series past the last color are gray.
          </Text>
        </Group>
      )}
      <div>
        <Text size="sm" c="dimmed" mb="xs">
          For good and bad values, wherever a chart asks for them.
        </Text>
        <SimpleGrid cols={{ base: 2, sm: 4 }}>
          {(['positive', 'negative'] as const).map((name) => (
            <ColorField
              key={name}
              label={name === 'positive' ? 'Positive' : 'Negative'}
              value={colors[name]}
              own={chartThemes[edited][name]}
              note={note(colors[name], (item) => themes[item][name])}
              disabled={saving}
              onChange={(next) => change({ [name]: next })}
            />
          ))}
        </SimpleGrid>
      </div>

      {warnings.length > 0 && (
        <Callout kind="warning" title="Some colors may be hard to see or tell apart">
          <List size="sm">
            {warnings.map((warning) => (
              <List.Item key={warning}>{warning}</List.Item>
            ))}
          </List>
        </Callout>
      )}
      {error && <Callout kind="error">{error}</Callout>}
      <Group>
        <Button onClick={() => void save()} loading={saving} disabled={!changed || !complete(draft)}>
          Save
        </Button>
        <Button variant="default" onClick={() => setDraft(saved)} disabled={!changed || saving}>
          Discard
        </Button>
        <Button
          variant="subtle"
          color="gray"
          ml="auto"
          onClick={() => setDraft(glintColors)}
          disabled={saving || same(draft, glintColors)}
        >
          Use Glint’s colors
        </Button>
      </Group>

      <Group justify="space-between">
        <Title order={4} size="h5">
          Preview
        </Title>
        {/* With separate colors, the switch above the fields chooses. */}
        {!draft.dark && <ModeSwitch label="Preview in" mode={mode} onChange={setMode} />}
      </Group>
      <ColorPreview colors={drawn} mode={mode} />
      <LeaveGuard changed={changed} />
    </Stack>
  );
}

function ModeSwitch({ label, mode, onChange }: { label: string; mode: Mode; onChange: (mode: Mode) => void }) {
  return (
    <SegmentedControl
      aria-label={label}
      size="xs"
      style={{ alignSelf: 'flex-start' }}
      data={[
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
      ]}
      value={mode}
      onChange={(value) => onChange(value as Mode)}
    />
  );
}

/** Asks before leaving with unsaved colors, whether to another page or by reloading. */
function LeaveGuard({ changed }: { changed: boolean }) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => changed && nextLocation.pathname !== currentLocation.pathname,
  );
  useEffect(() => {
    if (!changed) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);
  return (
    <Modal opened={blocker.state === 'blocked'} onClose={() => blocker.reset?.()} title="Leave without saving?">
      <Stack>
        <Text size="sm">Your changes to the chart colors will be lost.</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => blocker.reset?.()}>
            Stay
          </Button>
          <Button color="red" onClick={() => blocker.proceed?.()}>
            Leave
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
