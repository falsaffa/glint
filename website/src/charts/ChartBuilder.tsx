import { Alert, Box, Flex, Group, ScrollArea, SegmentedControl, Stack } from '@mantine/core';
import { useCallback, useMemo, useState, type ReactNode } from 'react';

import { Chart, ChartProblems } from './Chart';
import type { ChartConfig } from './config';
import { ConfigEditor } from './ConfigEditor';
import { draftFromConfig, draftFromJson, type ChartDraft } from './draft';
import { ChartForm } from './form/ChartForm';
import { resolveChart, type ChartData } from './resolve';
import { parseConfig, type Problem } from './validate';

interface Props {
  draft: ChartDraft;
  data: ChartData;
  onChange: (draft: ChartDraft) => void;
  /** Buttons next to the switch between form and JSON. */
  actions?: ReactNode;
  /** Shown below the chart. Without it, the chart fills the height. */
  children?: ReactNode;
}

const noProblems: Problem[] = [];

/**
 * Edits a chart as a form or as JSON on the left, and draws it on the right.
 * It fills the height of its parent, except on narrow screens, where the form
 * goes below the chart.
 */
export default function ChartBuilder({ draft, data, onChange, actions, children }: Props) {
  const [view, setView] = useState('form');

  const editForm = useCallback((config: ChartConfig) => onChange(draftFromConfig(config)), [onChange]);
  const editJson = (json: string) => {
    // The editor also reports text that it was given, which isn't an edit.
    if (json !== draft.json) {
      onChange(draftFromJson(json, draft));
    }
  };

  const checked = useMemo(() => {
    const parsed = parseConfig(draft.json);
    const resolved = parsed.ok ? resolveChart(parsed.value, data) : parsed;
    return parsed.ok && resolved.ok
      ? { drawable: { config: parsed.value, data }, problems: noProblems }
      : { drawable: null, problems: resolved.ok ? noProblems : resolved.problems };
  }, [draft.json, data]);
  // While there's a problem, the last chart stays, with the data it was drawn from.
  const [lastDrawn, setLastDrawn] = useState(checked.drawable);
  if (checked.drawable && checked.drawable !== lastDrawn) {
    setLastDrawn(checked.drawable);
  }

  return (
    <Flex direction={{ base: 'column-reverse', md: 'row' }} gap="md" h={{ md: '100%' }}>
      <Stack gap="sm" w={{ md: '33.333%' }} h={{ md: '100%' }} flex="none">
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
            <ChartForm config={draft.config} data={data} problems={checked.problems} onChange={editForm} />
          </ScrollArea>
        )}
      </Stack>
      <Stack gap="sm" flex={1} miw={0} style={{ overflowY: 'auto' }}>
        {!checked.drawable && <ChartProblems problems={checked.problems} />}
        {lastDrawn && (
          <Box flex={children ? 'none' : 1} opacity={checked.drawable ? 1 : 0.35} aria-hidden={!checked.drawable}>
            <Chart {...lastDrawn} height={children ? 420 : 'fill'} />
          </Box>
        )}
        {children}
      </Stack>
    </Flex>
  );
}
