import { ActionIcon, Button, Center, Group, Loader, Paper, Stack, Text, Title } from '@mantine/core';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Chart, ChartProblems } from '../charts/Chart';
import { ChartColorsProvider } from '../charts/ChartColorsProvider';
import { Callout } from '../components/Callout';
import { ExpandIcon, OpenIcon, ShrinkIcon } from '../components/icons';
import { readAnswer, type Answer, type ShownChart } from './data';
import { setAnswers } from './engine';
import { joinHost, type Host, type HostContext, type ToolResult } from './host';

/** As tall as a chart on a dashboard. In a conversation, nothing scrolls inside it. */
const chartHeight = 360;
/** The heading, the padding, and the space between. */
const aroundChart = 96;
const leastHeight = 200;

type State = { kind: 'waiting' } | { kind: 'cancelled' } | Answer;

interface Props {
  /** The app's light or dark mode, for the page around this to follow. */
  onTheme: (theme: 'light' | 'dark' | undefined) => void;
}

/** One of Glint's charts, in a conversation with an AI app. */
export function ChartView({ onTheme }: Props) {
  const [state, setState] = useState<State>({ kind: 'waiting' });
  const [context, setContext] = useState<HostContext>({});
  const host = useRef<Host>(null);
  const page = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let input: Record<string, unknown> | null = null;
    let tool: string | undefined;
    let left = false;
    const show = (result: ToolResult) => {
      const answer = readAnswer(result);
      setAnswers(answer.kind === 'chart' ? answer.chart.answers : new Map());
      setState(answer);
      return answer;
    };
    const joined = joinHost({
      onContext: (next) => {
        tool = next.toolInfo?.tool?.name;
        setContext(next);
        onTheme(next.theme);
      },
      onInput: (next) => {
        input = next;
      },
      onResult: (result) => {
        if (show(result).kind !== 'missing' || !tool || !input) {
          return;
        }
        // Opening an old conversation, some apps leave out the part that only
        // this page reads. Showing the chart again gets it, as it is now.
        setState({ kind: 'waiting' });
        joined.callTool(tool, input).then(
          (again) => left || show(again ?? result),
          () => left || show(result),
        );
      },
      onCancelled: () => setState({ kind: 'cancelled' }),
    });
    host.current = joined;
    return () => {
      left = true;
      joined.leave();
    };
  }, [onTheme]);

  const full = context.displayMode === 'fullscreen';
  // The app makes room for the page, so it's told whenever that changes.
  useEffect(() => {
    const element = page.current;
    if (!element || full) {
      return;
    }
    const tell = () => {
      const { width, height } = element.getBoundingClientRect();
      host.current?.resized(Math.ceil(width), Math.ceil(height));
    };
    const observer = new ResizeObserver(tell);
    observer.observe(element);
    tell();
    return () => observer.disconnect();
  }, [full]);

  const { top = 0, right = 0, bottom = 0, left = 0 } = context.safeAreaInsets ?? {};
  const { height: fixed, maxHeight = fixed } = context.containerDimensions ?? {};
  const height = Math.max(leastHeight, Math.min(chartHeight, (maxHeight ?? Infinity) - aroundChart - top - bottom));
  const other = full ? 'inline' : 'fullscreen';
  const openLink = async (url: string) => (await host.current?.openLink(url)) ?? false;
  return (
    // The padding leaves room for the card's border, which the app's edge would cut.
    <div
      ref={page}
      style={{ padding: `${top + 1}px ${right + 1}px ${bottom + 1}px ${left + 1}px`, height: full ? '100vh' : undefined }}
    >
      <Paper withBorder radius="md" p="md" h={full ? '100%' : undefined}>
        {state.kind === 'chart' ? (
          <Shown
            chart={state.chart}
            height={full ? 'fill' : height}
            openLink={openLink}
            resize={context.availableDisplayModes?.includes(other) ? () => void host.current?.requestDisplayMode(other) : null}
            full={full}
          />
        ) : (
          <Message state={state} height={height} openLink={openLink} />
        )}
      </Paper>
    </div>
  );
}

function Message({ state, height, openLink }: { state: Exclude<State, { kind: 'chart' }>; height: number; openLink: Host['openLink'] }) {
  switch (state.kind) {
    case 'waiting':
      return (
        <Center h={height + 40}>
          <Loader size="sm" aria-label="Loading the chart" />
        </Center>
      );
    case 'cancelled':
      return <Text size="sm">The chart was cancelled.</Text>;
    case 'error':
      return (
        <Callout kind="error" p="xs" title="This chart didn’t work">
          <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
            {state.message}
          </Text>
        </Callout>
      );
    case 'missing':
      return (
        <Group justify="space-between">
          <Text size="sm">This app didn’t pass on the chart’s values.</Text>
          {state.url && <OpenButton url={state.url} openLink={openLink} />}
        </Group>
      );
  }
}

interface ShownProps {
  chart: ShownChart;
  height: number | 'fill';
  full: boolean;
  openLink: Host['openLink'];
  /** Fills the screen, or goes back to the conversation. Null if the app can't. */
  resize: (() => void) | null;
}

function Shown({ chart, height, full, openLink, resize }: ShownProps) {
  const { name, url, config, data, rowCount, colors } = chart;
  let body: ReactNode;
  if (!config.ok) {
    body = <ChartProblems problems={config.problems} />;
  } else if (!data) {
    body = (
      <Callout kind="warning" p="xs" title="Too much data to show here">
        <Text size="sm">
          This chart has {rowCount.toLocaleString('en')} rows, which is more than fits in a conversation. Open it in Glint to see it.
        </Text>
      </Callout>
    );
  } else if (data.rows.length === 0) {
    body = (
      <Text size="sm" c="dimmed">
        The query returned no rows.
      </Text>
    );
  } else {
    body = <Chart config={config.value} data={data} height={height} />;
  }
  return (
    <ChartColorsProvider colors={colors}>
      <Stack gap="sm" h={full ? '100%' : undefined}>
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <Title order={1} size="h4" style={{ overflowWrap: 'anywhere' }}>
            {name}
          </Title>
          <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
            {url && <OpenButton url={url} openLink={openLink} />}
            {resize && (
              <ActionIcon variant="default" size={30} aria-label={full ? 'Back to the conversation' : 'Fill the screen'} onClick={resize}>
                {full ? <ShrinkIcon /> : <ExpandIcon />}
              </ActionIcon>
            )}
          </Group>
        </Group>
        {full ? <div style={{ flex: 1, minHeight: 0 }}>{body}</div> : body}
      </Stack>
    </ChartColorsProvider>
  );
}

function OpenButton({ url, openLink }: { url: string; openLink: Host['openLink'] }) {
  const [refused, setRefused] = useState(false);
  if (refused) {
    // The page can't open it either, so here it is to copy.
    return (
      <Text size="xs" maw={260} style={{ overflowWrap: 'anywhere', userSelect: 'all' }}>
        {url}
      </Text>
    );
  }
  return (
    <Button
      variant="default"
      size="xs"
      rightSection={<OpenIcon size={14} />}
      onClick={() => {
        void (async () => setRefused(!(await openLink(url))))();
      }}
    >
      Open in Glint
    </Button>
  );
}
