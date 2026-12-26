import { Divider, Loader, Radio, Stack, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';

import { settingsClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { TopLevelFolders } from '../../gen/glint/v1/settings_pb';
import { DashboardsSection } from './DashboardsSection';

const choices = [
  { value: TopLevelFolders.EDITORS, label: 'Editors and admins' },
  { value: TopLevelFolders.ADMINS, label: 'Admins only' },
];

/** Settings › General: Glint's own settings. */
export function GeneralTab() {
  const [topLevel, setTopLevel] = useState<TopLevelFolders | null>(null);
  const [cacheMinutes, setCacheMinutes] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    settingsClient.getGeneral({}).then(
      (res) => {
        setCacheMinutes(res.general?.dashboardCacheMinutes ?? 0);
        setTopLevel(res.general?.topLevelFolders ?? TopLevelFolders.EDITORS);
      },
      (failure: unknown) => setError(errorMessage(failure)),
    );
  }, []);

  async function choose(value: TopLevelFolders) {
    const before = topLevel;
    setTopLevel(value);
    setSaving(true);
    setError(null);
    try {
      await settingsClient.updateGeneral({ general: { topLevelFolders: value } });
    } catch (failure) {
      setTopLevel(before);
      setError(errorMessage(failure));
    }
    setSaving(false);
  }

  if (topLevel === null) {
    return error ? <Callout kind="error">{error}</Callout> : <Loader aria-label="Loading settings" />;
  }
  return (
    <Stack maw={560}>
      <Title order={3} size="h4">
        Folders
      </Title>
      <Radio.Group
        label="Who can create folders at the top level"
        description="Anyone can still create folders inside the folders they can edit."
        value={String(topLevel)}
        onChange={(value) => void choose(Number(value) as TopLevelFolders)}
      >
        <Stack gap="xs" mt="xs">
          {choices.map((choice) => (
            <Radio key={choice.value} value={String(choice.value)} label={choice.label} disabled={saving} />
          ))}
        </Stack>
      </Radio.Group>
      {error && <Callout kind="error">{error}</Callout>}
      {saving && (
        <Text size="xs" c="dimmed">
          Saving…
        </Text>
      )}
      <Divider my="xs" />
      <DashboardsSection minutes={cacheMinutes} topLevelFolders={topLevel} />
    </Stack>
  );
}
