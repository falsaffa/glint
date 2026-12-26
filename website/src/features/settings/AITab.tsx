import { Loader, Stack, Switch, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';

import { settingsClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { useAppDispatch } from '../../store';
import { appsSwitched } from '../session/appsSlice';

/** Settings › AI: whether AI apps can use Glint through its MCP server. */
export function AITab() {
  const dispatch = useAppDispatch();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    settingsClient.getAiSettings({}).then(
      (res) => setEnabled(res.settings?.mcpEnabled ?? false),
      (failure: unknown) => setError(errorMessage(failure)),
    );
  }, []);

  async function choose(value: boolean) {
    setEnabled(value);
    setSaving(true);
    setError(null);
    try {
      await settingsClient.updateAiSettings({ settings: { mcpEnabled: value } });
      // The account menu shows or hides how to connect an app.
      dispatch(appsSwitched(value));
    } catch (failure) {
      setEnabled(!value);
      setError(errorMessage(failure));
    }
    setSaving(false);
  }

  if (enabled === null) {
    return error ? <Callout kind="error">{error}</Callout> : <Loader aria-label="Loading AI settings" />;
  }
  return (
    <Stack maw={560}>
      <Title order={3} size="h4">
        AI apps (MCP)
      </Title>
      <Switch
        label="Let AI apps use Glint"
        description="People can connect apps such as Claude and Cursor from their account menu. Turning this off also stops apps that are already connected, right away."
        checked={enabled}
        disabled={saving}
        onChange={(event) => void choose(event.currentTarget.checked)}
      />
      <Text size="sm" c="dimmed">
        An app can only do what the person who connected it can, with their role and their access to folders and
        connections. What it reads, query results included, goes to the app and the AI model behind it.
      </Text>
      {error && <Callout kind="error">{error}</Callout>}
    </Stack>
  );
}
