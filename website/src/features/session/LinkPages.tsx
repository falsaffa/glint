import { Anchor, Button, Card, Center, Code, Divider, Loader, Stack, Text, TextInput, Title } from '@mantine/core';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useParams } from 'react-router';

import {
  createPasskey,
  describeInvitation,
  describeLink,
  passkeyMessage,
  PasskeyError,
  type InvitationInfo,
} from '../../api/passkeys';
import { listSignInProviders, signInUrl, type SignInProvider } from '../../api/signIn';
import { Callout } from '../../components/Callout';
import { Brand } from '../../design/brand';
import { forPasswordManagers } from '../../design/passwordManagers';

// These pages work without a session. They call only /auth/, never the API.

/** The page a setup link, sign-in link, or invitation opens, in the sign-in page's card. */
function LinkCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Center mih="100vh" p="md">
      <Card withBorder w="100%" maw={420} p="xl">
        <Stack>
          <Brand />
          <Title order={1} size="h2">
            {title}
          </Title>
          {children}
        </Stack>
      </Card>
    </Center>
  );
}

/** Loads the link with describe, and the providers, and says if the link doesn't work. */
function useLink<T>(token: string, describe: (token: string) => Promise<T>) {
  const [link, setLink] = useState<T | 'loading' | { problem: string; reason: string }>('loading');
  const [providers, setProviders] = useState<SignInProvider[]>([]);
  useEffect(() => {
    describe(token).then(setLink, (failure: unknown) =>
      setLink({ problem: passkeyMessage(failure), reason: failure instanceof PasskeyError ? failure.reason : 'failed' }),
    );
    // Without them, there's still the passkey.
    listSignInProviders().then(setProviders, () => setProviders([]));
  }, [token, describe]);
  return { link, providers };
}

function isProblem(link: unknown): link is { problem: string; reason: string } {
  return typeof link === 'object' && link !== null && 'problem' in link;
}

/** Makes a passkey, then opens Glint signed in. */
function usePasskeyButton(make: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function run() {
    setBusy(true);
    setProblem(null);
    try {
      await make();
      window.location.assign('/');
    } catch (failure) {
      setProblem(passkeyMessage(failure));
      setBusy(false);
    }
  }
  return { busy, problem, run };
}

function ProviderButtons({ providers, href }: { providers: SignInProvider[]; href: (p: SignInProvider) => string }) {
  if (providers.length === 0) {
    return null;
  }
  return (
    <>
      <Divider label="or" labelPosition="center" />
      {providers.map((provider) => (
        <Button key={provider.name} component="a" href={href(provider)} variant="default" fullWidth>
          Continue with {provider.label}
        </Button>
      ))}
    </>
  );
}

/** /setup/:token: makes Glint's first Admin. */
export function SetupPage() {
  const { token = '' } = useParams();
  const { link, providers } = useLink(token, describeLink);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const passkey = usePasskeyButton(() => createPasskey({ purpose: 'setup', token, name, email }));

  if (link === 'loading') {
    return (
      <LinkCard title="Set up Glint">
        <Loader size="sm" aria-label="Checking the link" />
      </LinkCard>
    );
  }
  if (isProblem(link)) {
    return (
      <LinkCard title="Set up Glint">
        <Callout kind="error" title="This setup link doesn't work">
          {link.reason === 'set_up' || link.reason === 'link_used' ? (
            <>Glint is set up already. </>
          ) : (
            <>
              {link.problem} Whoever installed Glint can run <Code>glint setup-link</Code> again to get a new one.{' '}
            </>
          )}
          <Anchor href="/">Sign in</Anchor>
        </Callout>
      </LinkCard>
    );
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void passkey.run();
  }

  return (
    <LinkCard title="Set up Glint">
      <Text>You&apos;ll be its first admin. After this, you invite everyone else.</Text>
      {passkey.problem && (
        <Callout kind="error" title="Glint isn't set up yet">
          {passkey.problem}
        </Callout>
      )}
      <form onSubmit={submit}>
        <Stack>
          <TextInput {...forPasswordManagers} label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} required maxLength={100} />
          <TextInput
            {...forPasswordManagers}
            label="Email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.currentTarget.value)}
            required
            maxLength={254}
          />
          <Button type="submit" loading={passkey.busy} fullWidth>
            Create a passkey
          </Button>
        </Stack>
      </form>
      <Text size="xs" c="dimmed">
        A passkey signs you in with your fingerprint, face, or device PIN. Glint never stores a password.
      </Text>
      <ProviderButtons providers={providers} href={(p) => signInUrl(p, { setup: token })} />
    </LinkCard>
  );
}

/** /sign-in-link/:token: adds a way in for someone, such as after losing a passkey. */
export function SignInLinkPage() {
  const { token = '' } = useParams();
  const { link, providers } = useLink(token, describeLink);
  const passkey = usePasskeyButton(() => createPasskey({ purpose: 'link', token }));

  if (link === 'loading') {
    return (
      <LinkCard title="Add a way to sign in">
        <Loader size="sm" aria-label="Checking the link" />
      </LinkCard>
    );
  }
  if (isProblem(link)) {
    return (
      <LinkCard title="Add a way to sign in">
        <Callout kind="error" title="This sign-in link doesn't work">
          {link.problem} Ask an admin to make a new one. <Anchor href="/">Sign in</Anchor>
        </Callout>
      </LinkCard>
    );
  }
  return (
    <LinkCard title="Add a way to sign in">
      <Text>
        Hi {link.name}. Make a passkey on this device
        {providers.length > 0 ? ', or link your account below' : ''}. Your other ways to sign in keep working.
      </Text>
      {passkey.problem && (
        <Callout kind="error" title="Nothing was added">
          {passkey.problem}
        </Callout>
      )}
      <Button onClick={() => void passkey.run()} loading={passkey.busy} fullWidth>
        Create a passkey
      </Button>
      <ProviderButtons providers={providers} href={(p) => signInUrl(p, { link: token })} />
      <Text size="xs" c="dimmed">
        The link works once. {link.email && <>It&apos;s for {link.email}.</>}
      </Text>
    </LinkCard>
  );
}

// Why an invitation's link doesn't work.
const invitationProblems: Record<string, { title: string; message: string }> = {
  link_expired: { title: 'This invitation has expired', message: 'Ask an admin to send you a new one.' },
  link_used: { title: 'This invitation was used', message: 'It works only once. If it was you, sign in.' },
  link_invalid: {
    title: "This invitation link doesn't work",
    message: 'It may have been replaced by a newer one. Check for a newer email, or ask an admin to send it again.',
  },
};

const roleNames: Record<InvitationInfo['role'], string> = { admin: 'an Admin', editor: 'an Editor', viewer: 'a Viewer' };

/** /invite/:token: joins Glint with an invitation's link. The link is all it takes. */
export function InvitePage() {
  const { '*': token = '' } = useParams();
  const { link, providers } = useLink(token, describeInvitation);
  const passkey = usePasskeyButton(() => createPasskey({ purpose: 'invite', token }));

  if (link === 'loading') {
    return (
      <LinkCard title="Join Glint">
        <Loader size="sm" aria-label="Checking the invitation" />
      </LinkCard>
    );
  }
  if (isProblem(link)) {
    const problem = invitationProblems[link.reason] ?? {
      title: "Glint couldn't open your invitation",
      message: 'Try the link again in a few minutes.',
    };
    return (
      <LinkCard title="Join Glint">
        <Callout kind="error" title={problem.title}>
          {problem.message} <Anchor href="/">Sign in</Anchor>
        </Callout>
      </LinkCard>
    );
  }
  return (
    <LinkCard title="Join Glint">
      <Text>
        {link.invitedBy || 'An admin'} invited you to join as {roleNames[link.role] ?? 'a member'}.
      </Text>
      <Text size="sm" c="dimmed">
        The invitation is for {link.name}, {link.email}.
      </Text>
      {passkey.problem && (
        <Callout kind="error" title="You haven't joined yet">
          {passkey.problem}
        </Callout>
      )}
      <Button onClick={() => void passkey.run()} loading={passkey.busy} fullWidth>
        Create a passkey
      </Button>
      <Text size="xs" c="dimmed">
        A passkey signs you in with your fingerprint, face, or device PIN. Glint never stores a password.
      </Text>
      <ProviderButtons providers={providers} href={(p) => signInUrl(p, { invite: token })} />
    </LinkCard>
  );
}
