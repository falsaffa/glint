import { Box, Button, Stack, Switch, Title } from '@mantine/core';
import { useState, type FormEvent } from 'react';

import { settingsClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import type { TopLevelFolders } from '../../gen/glint/v1/settings_pb';
import { KeepFor } from '../dashboards/KeepFor';

interface Props {
  /** For how many minutes results are kept now. Zero is not at all. */
  minutes: number;
  /** The other general setting, which goes along with every save. */
  topLevelFolders: TopLevelFolders;
}

/** How long dashboards' results are kept, for those without a time of their own. */
export function DashboardsSection({ minutes, topLevelFolders }: Props) {
  const [saved, setSaved] = useState(minutes);
  const [on, setOn] = useState(minutes > 0);
  const [time, setTime] = useState<number | null>(minutes || 15);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = on ? time : 0;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (chosen === null || chosen === saved) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await settingsClient.updateGeneral({
        general: { topLevelFolders, dashboardCacheMinutes: chosen },
      });
      setSaved(chosen);
    } catch (failure) {
      setError(errorMessage(failure));
    }
    setSaving(false);
  }

  return (
    <form onSubmit={(event) => void save(event)} noValidate>
      <Stack align="flex-start">
        <Title order={3} size="h4">
          Dashboards
        </Title>
        <Switch
          label="Keep results for a while"
          description="People who open a dashboard within this time see the same results, without asking the database again. They can always refresh it, and a dashboard can have a time of its own."
          checked={on}
          onChange={(event) => setOn(event.currentTarget.checked)}
        />
        {on && (
          <Box>
            <KeepFor minutes={time ?? 15} onChange={setTime} />
          </Box>
        )}
        {error && <Callout kind="error">{error}</Callout>}
        <Button type="submit" loading={saving} disabled={chosen === null || chosen === saved}>
          Save
        </Button>
      </Stack>
    </form>
  );
}
