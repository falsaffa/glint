import {
  ActionIcon,
  Alert,
  Box,
  Code,
  CopyButton,
  Loader,
  Modal,
  Radio,
  Stack,
  Tabs,
  Text,
  Tooltip,
} from '@mantine/core';
import { useEffect, useState, type ReactNode } from 'react';

import { appClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { CheckIcon, DuplicateIcon } from '../../components/icons';
import type { GetAppSetupResponse } from '../../gen/glint/v1/app_pb';
import { claudeCodeCommands, cursorConfig, reachableFromCloud, type Access } from './appSetup';

/**
 * How to connect an AI app to Glint's MCP server. Glint can only suggest what
 * to allow: the person grants it on PocketID's screen.
 */
export function ConnectAppDialog({ onClose }: { onClose: () => void }) {
  const [setup, setSetup] = useState<GetAppSetupResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [access, setAccess] = useState<Access>('read');

  useEffect(() => {
    let current = true;
    appClient.getAppSetup({}).then(
      (response) => current && setSetup(response),
      (e: unknown) => current && setError(errorMessage(e)),
    );
    return () => {
      current = false;
    };
  }, []);

  return (
    <Modal opened onClose={onClose} title="Connect AI apps (MCP)" size="lg">
      <Stack>
        <Text size="sm">
          Apps such as Claude and Cursor can use Glint as you, to explore your data and build charts and dashboards. An
          app can never do more than you can.
        </Text>
        <Radio.Group
          label="What should the app be allowed to do?"
          value={access}
          onChange={(v) => setAccess(v as Access)}
        >
          <Stack gap="xs" mt="xs">
            <Radio
              value="read"
              label="Only read"
              description="See connections, schemas, charts, and dashboards, and run read-only queries on your databases."
            />
            <Radio
              value="change"
              label="Read and make changes"
              description="Also create, edit, and delete charts, dashboards, and folders. Apps of admins can also add connections. Apps can never change or delete a connection."
            />
          </Stack>
        </Radio.Group>
        <Text size="sm" c="dimmed">
          Either way, query results go to the app and the AI model behind it.
        </Text>
        {error && <Alert color="red">{error}</Alert>}
        {!setup && !error && <Loader size="sm" aria-label="Loading the setup steps" />}
        {setup && <Steps setup={setup} access={access} />}
        <Text size="sm" c="dimmed">
          To disconnect an app, remove its access in PocketID. It can take up to an hour to stop working.
        </Text>
      </Stack>
    </Modal>
  );
}

function Steps({ setup, access }: { setup: GetAppSetupResponse; access: Access }) {
  const approve =
    access === 'change'
      ? 'PocketID opens and asks what to allow. Leave “Make changes” ticked.'
      : 'PocketID opens and asks what to allow. If it lists “Make changes”, untick it.';
  return (
    <Tabs defaultValue="claude-code" keepMounted={false}>
      <Tabs.List>
        <Tabs.Tab value="claude-code">Claude Code</Tabs.Tab>
        <Tabs.Tab value="cursor">Cursor</Tabs.Tab>
        <Tabs.Tab value="cloud">Claude and ChatGPT</Tabs.Tab>
        <Tabs.Tab value="other">Other</Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="claude-code" pt="md">
        <StepList>
          <Step n={1}>
            Run this in a terminal, in your project’s folder:
            <Copyable text={claudeCodeCommands(setup, access)} />
          </Step>
          <Step n={2}>{approve}</Step>
        </StepList>
        <Text size="sm" c="dimmed" mt="sm">
          Already connected? Run <Code>claude mcp remove glint</Code> first to change what it may do.
        </Text>
      </Tabs.Panel>
      <Tabs.Panel value="cursor" pt="md">
        <StepList>
          <Step n={1}>
            Add this to <Code>~/.cursor/mcp.json</Code>:
            <Copyable text={cursorConfig(setup, access)} />
          </Step>
          <Step n={2}>In Cursor’s MCP settings, connect to glint.</Step>
          <Step n={3}>{approve}</Step>
        </StepList>
      </Tabs.Panel>
      <Tabs.Panel value="cloud" pt="md">
        {reachableFromCloud(setup.mcpUrl) ? (
          <StepList>
            <Step n={1}>
              In the app’s settings, add a custom connector with this address. Leave the client ID empty.
              <Copyable text={setup.mcpUrl} />
            </Step>
            <Step n={2}>{approve}</Step>
          </StepList>
        ) : (
          <Alert color="yellow" title="These apps can’t reach this Glint">
            They connect from the internet, so Glint needs a public HTTPS address. Its address for AI apps is{' '}
            <Code>{setup.mcpUrl}</Code>.
          </Alert>
        )}
      </Tabs.Panel>
      <Tabs.Panel value="other" pt="md">
        <StepList>
          <Step n={1}>
            Add a remote (HTTP) MCP server with this address:
            <Copyable text={setup.mcpUrl} />
          </Step>
          <Step n={2}>
            If the app runs on your computer and asks for a client ID, use this one. There is no client secret.
            <Copyable text={setup.clientId} />
          </Step>
          <Step n={3}>
            If it asks for scopes, use:
            <Copyable text={access === 'change' ? 'read change' : 'read'} />
          </Step>
          <Step n={4}>{approve}</Step>
        </StepList>
      </Tabs.Panel>
    </Tabs>
  );
}

/** A numbered step. It isn't indented, so what there is to copy gets the dialog's whole width. */
function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <Text component="li" size="sm">
      {n}. {children}
    </Text>
  );
}

function StepList({ children }: { children: ReactNode }) {
  return (
    <Stack component="ol" gap="sm" m={0} p={0} style={{ listStyle: 'none' }}>
      {children}
    </Stack>
  );
}

/** Text in a box, with an icon in its corner that copies it. */
function Copyable({ text }: { text: string }) {
  return (
    <Box pos="relative" mt="xs">
      <Code block pr={44} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {text}
      </Code>
      <CopyButton value={text}>
        {({ copied, copy }) => (
          <Tooltip label={copied ? 'Copied' : 'Copy'}>
            <ActionIcon
              pos="absolute"
              top={7}
              right={7}
              size={24}
              variant="subtle"
              color={copied ? 'green' : 'gray'}
              aria-label={copied ? 'Copied' : 'Copy'}
              onClick={copy}
            >
              {copied ? <CheckIcon size={16} /> : <DuplicateIcon />}
            </ActionIcon>
          </Tooltip>
        )}
      </CopyButton>
    </Box>
  );
}
