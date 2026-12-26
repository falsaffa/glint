import { Box, Button, Group, Modal, Radio, Stack } from '@mantine/core';
import { useState, type FormEvent } from 'react';

import { dashboardClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { useAppDispatch } from '../../store';
import { dashboardSettingsSaved, type Dashboard } from './dashboardSlice';
import { KeepFor } from './KeepFor';
import { duration } from './keeping';

type Choice = 'default' | 'own' | 'off';

/** A dashboard's settings, which are about it rather than on it. They save at once, apart from edit mode. */
export function DashboardSettingsDialog({ dashboard, onClose }: { dashboard: Dashboard; onClose: () => void }) {
  const { id, cacheMinutes, defaultCacheMinutes } = dashboard;
  const dispatch = useAppDispatch();
  const [choice, setChoice] = useState<Choice>(cacheMinutes === null ? 'default' : cacheMinutes === 0 ? 'off' : 'own');
  const startsAs = cacheMinutes || defaultCacheMinutes || 15;
  const [minutes, setMinutes] = useState<number | null>(startsAs);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (choice === 'own' && minutes === null) {
      return;
    }
    const chosen = choice === 'default' ? null : choice === 'off' ? 0 : minutes;
    setSaving(true);
    setError(null);
    try {
      await dashboardClient.updateDashboardSettings({
        dashboardId: id,
        settings: { cacheMinutes: chosen ?? undefined },
      });
      dispatch(dashboardSettingsSaved({ id, cacheMinutes: chosen }));
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
      setSaving(false);
    }
  }

  return (
    <Modal opened onClose={onClose} title="Dashboard settings">
      <form onSubmit={(event) => void save(event)} noValidate>
        <Stack>
          <Radio.Group
            label="Keep results"
            description="Within this time, everyone who opens the dashboard sees the same results, without asking the database again. Refresh always asks."
            value={choice}
            onChange={(value) => setChoice(value as Choice)}
          >
            <Stack gap="sm" mt="sm">
              <Radio
                value="default"
                label={`As Glint does, ${defaultCacheMinutes === 0 ? 'which is not to keep them' : duration(defaultCacheMinutes)}`}
              />
              <Radio value="own" label="For a time of its own" />
              {choice === 'own' && (
                <Box pl="xl">
                  <KeepFor minutes={startsAs} onChange={setMinutes} />
                </Box>
              )}
              <Radio value="off" label="Don’t keep them" description="Every opening asks the database." />
            </Stack>
          </Radio.Group>
          {error && <Callout kind="error">{error}</Callout>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={saving} disabled={choice === 'own' && minutes === null}>
              Save
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
