import { Button, Group, Modal, NumberInput, Stack, Switch, Text } from '@mantine/core';
import { useState, type FormEvent } from 'react';

import { auditClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import type { AuditSettings } from '../../gen/glint/v1/audit_pb';

/** What the log keeps, and for how long. */
export type Options = Pick<AuditSettings, 'enabled' | 'recordQueries' | 'keepDays'>;

/** The fewest and most days that entries can be kept for. The server has the same. */
const [minDays, maxDays] = [7, 3650];

/** Changes what the audit log keeps. Keeping entries for less time first says how many that deletes. */
export function OptionsDialog({
  options,
  onClose,
  onSaved,
}: {
  options: Options;
  onClose: () => void;
  onSaved: (options: Options) => void;
}) {
  const [enabled, setEnabled] = useState(options.enabled);
  const [recordQueries, setRecordQueries] = useState(options.recordQueries);
  const [days, setDays] = useState<number | string>(options.keepDays);
  const [deletes, setDeletes] = useState<bigint | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keepDays = Number(days);
  const daysFit = Number.isInteger(keepDays) && keepDays >= minDays && keepDays <= maxDays;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!daysFit) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (keepDays < options.keepDays && deletes === null) {
        const { count } = await auditClient.countOldAuditEvents({ keepDays });
        if (count > 0n) {
          setDeletes(count);
          setSaving(false);
          return;
        }
      }
      const { settings } = await auditClient.updateAuditSettings({ settings: { enabled, recordQueries, keepDays } });
      onSaved(settings ?? { enabled, recordQueries, keepDays });
    } catch (failure) {
      setError(errorMessage(failure));
      setSaving(false);
    }
  }

  return (
    <Modal opened onClose={onClose} title="Audit log options">
      <form onSubmit={(event) => void save(event)} noValidate>
        <Stack>
          <Switch
            label="Keep an audit log"
            description="Turning it off keeps what’s there."
            checked={enabled}
            onChange={(event) => setEnabled(event.currentTarget.checked)}
          />
          <Switch
            label="Record every query"
            description="Keeps the SQL and filter values people use, which can have personal details in them. Never the results."
            checked={enabled && recordQueries}
            disabled={!enabled}
            onChange={(event) => setRecordQueries(event.currentTarget.checked)}
          />
          <NumberInput
            label="Keep entries for"
            suffix=" days"
            min={minDays}
            max={maxDays}
            clampBehavior="none"
            allowDecimal={false}
            allowNegative={false}
            value={days}
            error={daysFit ? undefined : `Choose from ${minDays} to ${maxDays.toLocaleString()} days`}
            onChange={(value) => {
              setDays(value);
              setDeletes(null);
            }}
            w={180}
          />
          {deletes !== null && (
            <Callout kind="warning" title={`This deletes ${deletes.toLocaleString()} ${deletes === 1n ? 'entry' : 'entries'}`}>
              They’re older than {keepDays} days, and can’t be brought back.
            </Callout>
          )}
          {error && <Callout kind="error">{error}</Callout>}
          <Group justify="space-between">
            <Text size="xs" c="dimmed">
              Other admins are told
            </Text>
            <Group gap="xs">
              <Button variant="default" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" loading={saving} disabled={!daysFit} color={deletes === null ? undefined : 'red'}>
                {deletes === null ? 'Save' : 'Delete and save'}
              </Button>
            </Group>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
