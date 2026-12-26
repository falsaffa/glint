import {
  ActionIcon,
  Box,
  Checkbox,
  Code,
  CopyButton,
  Loader,
  Modal,
  Stack,
  Tabs,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { useEffect, useState, type ReactNode } from 'react';

import { appClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { CheckIcon, DuplicateIcon } from '../../components/icons';
import type { GetAppSetupResponse } from '../../gen/glint/v1/app_pb';
import { ConnectedApps } from '../account/ConnectedApps';
import { claudeCodeCommands, cursorConfig, permissions, reachableFromCloud, type Access } from './appSetup';
import { useIsAdmin } from './useIsAdmin';

/**
 * The AI apps connected to Glint's MCP server as the user, and how to connect
 * another. Glint then asks what to allow, on its own approval page.
 */
export function ConnectAppDialog({ onClose }: { onClose: () => void }) {
  const [setup, setSetup] = useState<GetAppSetupResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [access, setAccess] = useState<Access>({ change: false, remember: true, review: false });
  const isAdmin = useIsAdmin();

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
    <Modal.Stack>
      <Modal opened onClose={onClose} title="Connect AI apps (MCP)" size="lg" stackId="connect">
        <Stack>
          <Text size="sm">
            Apps such as Claude and Cursor can use Glint as you, to explore your data and build charts and dashboards. An
            app can never do more than you can.
          </Text>
          <ConnectedApps inDialog />
          <Title order={2} size="h4" mt="md">
            Connect an app
          </Title>
          <Stack gap="xs" role="group" aria-label="What the app may do">
            <Checkbox
              checked
              disabled
              label="Read"
              description="See connections, schemas, charts, and dashboards, and run read-only queries on your databases"
            />
            <Checkbox
              checked={access.remember}
              onChange={(e) => setAccess({ ...access, remember: e.currentTarget.checked })}
              label="Remember what you tell it"
              description="Keep what words mean to you and how you like your answers, and suggest it for everyone. Admins can see what it keeps."
            />
            <Checkbox
              checked={access.change}
              onChange={(e) => setAccess({ ...access, change: e.currentTarget.checked })}
              label="Make changes"
              description="Create, edit, and delete charts, dashboards, and folders. Apps of admins can also add connections. Apps can never change or delete a connection."
            />
            {isAdmin && (
              <Checkbox
                checked={access.review}
                onChange={(e) => setAccess({ ...access, review: e.currentTarget.checked })}
                label="Review context for everyone"
                description="Approve and decline suggestions, and go through missing words. Every connected AI app uses what you approve."
              />
            )}
          </Stack>
          <Text size="sm" c="dimmed">
            In every case, query results go to the app and the AI model behind it.
          </Text>
          {error && <Callout kind="error">{error}</Callout>}
          {!setup && !error && <Loader size="sm" aria-label="Loading the setup steps" />}
          {setup && <Steps setup={setup} access={access} />}
        </Stack>
      </Modal>
    </Modal.Stack>
  );
}

/** What to do on Glint's approval page, where some apps ask for everything whatever they were told. */
function whatToTick({ change, remember, review }: Access) {
  const options = [
    { name: '“Remember what you tell it”', wanted: remember },
    { name: '“Make changes”', wanted: change },
  ];
  const named = (wanted: boolean) => options.filter((o) => o.wanted === wanted).map((o) => o.name);
  const [leave, untick] = [named(true), named(false)];
  // Glint has this one unticked at first.
  return [
    'Glint opens and asks what to allow.',
    leave.length > 0 && `Leave ${leave.join(' and ')} ticked.`,
    untick.length > 0 && `If it lists ${untick.join(' or ')}, untick it.`,
    review && 'Tick “Review context for everyone”.',
  ]
    .filter(Boolean)
    .join(' ');
}

function Steps({ setup, access }: { setup: GetAppSetupResponse; access: Access }) {
  const approve = whatToTick(access);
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
          <Callout kind="error" title="These apps can’t reach this Glint">
            They connect from the internet, so Glint needs a public HTTPS address. Its address for AI apps is{' '}
            <Code>{setup.mcpUrl}</Code>.
          </Callout>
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
            <Copyable text={permissions(access).join(' ')} />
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
