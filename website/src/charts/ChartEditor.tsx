import { Box, ScrollArea, SegmentedControl, Stack } from '@mantine/core';
import { useCallback, useState } from 'react';

import { Callout } from '../components/Callout';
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
  /** Whether it can switch to editing the JSON. Without it, the JSON shows only when it has a mistake to fix. */
  withJson?: boolean;
}

/** Edits a chart as a form or as JSON. It fills the height of its parent. */
export function ChartEditor({ draft, data, problems, onChange, withJson = true }: Props) {
  const [chosen, setView] = useState('form');
  // A config that doesn't fit the format can only be fixed as JSON.
  const view = withJson ? chosen : draft.configIsCurrent ? 'form' : 'json';

  const editForm = useCallback((config: ChartConfig) => onChange(draftFromConfig(config)), [onChange]);
  const editJson = (json: string) => {
    // The editor also reports text that it was given, which isn't an edit.
    if (json !== draft.json) {
      onChange(draftFromJson(json, draft));
    }
  };

  return (
    <Stack gap="sm" h="100%">
      {withJson && (
        <SegmentedControl
          size="xs"
          aria-label="Edit with"
          data={[
            { value: 'form', label: 'Form' },
            { value: 'json', label: 'JSON' },
          ]}
          value={view}
          onChange={setView}
        />
      )}
      {!withJson && view === 'json' && (
        <Callout kind="error" title="This chart’s config has a mistake in it">
          Fix it here to go on using the form.
        </Callout>
      )}
      {view === 'json' && (
        <Box flex={1} mih={0}>
          <ConfigEditor value={draft.json} onChange={editJson} data={data} height="100%" />
        </Box>
      )}
      {view === 'form' && !draft.configIsCurrent && (
        <Callout kind="error" title="The JSON has a mistake in it">
          Fix it in the JSON view to go on using the form.
        </Callout>
      )}
      {view === 'form' && draft.configIsCurrent && (
        <ScrollArea flex={1} mih={0} type="scroll">
          <ChartForm config={draft.config} data={data} problems={problems} onChange={editForm} />
        </ScrollArea>
      )}
    </Stack>
  );
}
