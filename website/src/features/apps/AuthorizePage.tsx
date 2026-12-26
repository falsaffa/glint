import { Button, Card, Center, Checkbox, Group, Loader, Stack, Text, Title } from '@mantine/core';
import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router';

import { appClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { Brand } from '../../design/brand';
import type { DescribeAuthorizationResponse } from '../../gen/glint/v1/app_pb';

/** What an AI app put in the address, as OAuth names it. */
function requestFrom(search: string) {
  const q = new URLSearchParams(search);
  const get = (name: string) => q.get(name) ?? '';
  return {
    responseType: get('response_type'),
    clientId: get('client_id'),
    redirectUri: get('redirect_uri'),
    scope: get('scope'),
    state: get('state'),
    codeChallenge: get('code_challenge'),
    codeChallengeMethod: get('code_challenge_method'),
    resource: get('resource'),
  };
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <Center mih="100vh" p="md">
      <Card withBorder w="100%" maw={440} p="xl">
        <Stack>
          <Brand />
          {children}
        </Stack>
      </Card>
    </Center>
  );
}

/**
 * /apps/authorize: an AI app asks to use Glint as the signed-in person. Until
 * Glint has checked the app and where it goes back to, a problem is shown
 * here and nothing is sent to it.
 */
export function AuthorizePage() {
  const { search } = useLocation();
  const request = useMemo(() => requestFrom(search), [search]);
  const [app, setApp] = useState<DescribeAuthorizationResponse | { problem: string } | null>(null);
  const [change, setChange] = useState(true);
  const [remember, setRemember] = useState(true);
  // What it decides is for everyone, so it's never allowed by overlooking it.
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    appClient.describeAuthorization({ request }).then(setApp, (failure: unknown) => setApp({ problem: errorMessage(failure) }));
  }, [request]);

  async function decide(allow: boolean) {
    setBusy(allow ? 'allow' : 'deny');
    setProblem(null);
    try {
      const res = await appClient.authorize({ request, allow, change, remember, review });
      // Back to the app, which may be on this computer.
      window.location.assign(res.redirectUrl);
    } catch (failure) {
      setProblem(errorMessage(failure));
      setBusy(null);
    }
  }

  if (app === null) {
    return (
      <Page>
        <Loader size="sm" aria-label="Checking the app" />
      </Page>
    );
  }
  if ('problem' in app) {
    return (
      <Page>
        <Title order={1} size="h2">
          Connect an AI app
        </Title>
        <Callout kind="error" title="This app can't connect">
          {app.problem}
        </Callout>
      </Page>
    );
  }
  return (
    <Page>
      <Title order={1} size="h2">
        Allow {app.appName} to use Glint?
      </Title>
      <Text size="sm" c="dimmed">
        From {app.appAddress}. It acts as you, with what your role and access let you do.
      </Text>
      {problem && (
        <Callout kind="error" title="Nothing changed">
          {problem}
        </Callout>
      )}
      <Stack gap="xs">
        <Checkbox checked disabled label="Read your charts, dashboards, and data" />
        {app.asksToRemember && (
          <Checkbox
            checked={remember}
            onChange={(e) => setRemember(e.currentTarget.checked)}
            label="Remember what you tell it"
            description="Keep what words mean to you and how you like your answers, and suggest it for everyone. Admins can see what it keeps."
          />
        )}
        {app.asksToChange && (
          <Checkbox
            checked={change}
            onChange={(e) => setChange(e.currentTarget.checked)}
            label="Make changes"
            description="Create, edit, and delete charts, dashboards, and folders, and add connections"
          />
        )}
        {app.asksToReview && (
          <Checkbox
            checked={review}
            onChange={(e) => setReview(e.currentTarget.checked)}
            label="Review context for everyone"
            description="Approve and decline suggestions, and go through missing words. Every connected AI app uses what you approve."
          />
        )}
      </Stack>
      <Text size="xs" c="dimmed">
        You can disconnect it at any time on your Account page.
      </Text>
      <Group justify="flex-end">
        <Button variant="default" onClick={() => void decide(false)} loading={busy === 'deny'} disabled={busy === 'allow'}>
          Don&apos;t allow
        </Button>
        <Button onClick={() => void decide(true)} loading={busy === 'allow'} disabled={busy === 'deny'}>
          Allow
        </Button>
      </Group>
    </Page>
  );
}
