import { Alert, Box, Group, ScrollArea, SegmentedControl, Stack } from '@mantine/core';
import { useCallback, useState, type ReactNode } from 'react';

import type { ChartConfig } from './config';
import { ConfigEditor } from './ConfigEditor';
import { draftFromConfig, draftFromJson, type ChartDraft } from './draft';
import { ChartForm } from './form/ChartForm';
import type { ChartData } from './resolve';
import type { Problem } from './validate';

interface Props {
  draft: ChartDraft;
  data: ChartData;
  /** From checkDraft. */
  problems: Problem[];
  onChange: (draft: ChartDraft) => void;
  /** Buttons next to the switch between form and JSON. */
  actions?: ReactNode;
}

/** Edits a chart as a form or as JSON. It fills the height of its parent. */
export function ChartEditor({ draft, data, problems, onChange, actions }: Props) {
  const [view, setView] = useState('form');

  const editForm = useCallback((config: ChartConfig) => onChange(draftFromConfig(config)), [onChange]);
  const editJson = (json: string) => {
    // The editor also reports text that it was given, which isn't an edit.
    if (json !== draft.json) {
      onChange(draftFromJson(json, draft));
    }
  };

  return (
    <Stack gap="sm" h="100%">
      <Group gap="xs" wrap="nowrap">
        <SegmentedControl
          flex={1}
          size="xs"
          aria-label="Edit with"
          data={[
            { value: 'form', label: 'Form' },
            { value: 'json', label: 'JSON' },
          ]}
          value={view}
          onChange={setView}
        />
        {actions}
      </Group>
      {view === 'json' && (
        <Box flex={1} mih={0}>
          <ConfigEditor value={draft.json} onChange={editJson} data={data} height="100%" />
        </Box>
      )}
      {view === 'form' && !draft.configIsCurrent && (
        <Alert color="yellow" title="The JSON has a mistake in it">
          Fix it in the JSON view to go on using the form.
        </Alert>
      )}
      {view === 'form' && draft.configIsCurrent && (
        <ScrollArea flex={1} mih={0} type="auto" offsetScrollbars="y">
          <ChartForm config={draft.config} data={data} problems={problems} onChange={editForm} />
        </ScrollArea>
      )}
    </Stack>
  );
}
