import { Alert, Anchor, Button, Card, Center, Code, Divider, Loader, Stack, Text, TextInput, Title } from '@mantine/core';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useParams } from 'react-router';

import { createPasskey, describeLink, passkeyMessage, PasskeyError, type LinkInfo } from '../../api/passkeys';
import { listSignInProviders, signInUrl, type SignInProvider } from '../../api/signIn';

// These pages work without a session. They call only /auth/, never the API.

/** The page a setup or sign-in link opens, in the sign-in page's card. */
function LinkCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Center mih="100vh" p="md">
      <Card withBorder w="100%" maw={420} p="xl">
        <Stack>
          <Title order={1} size="h2">
            {title}
          </Title>
          {children}
        </Stack>
      </Card>
    </Center>
  );
}

/** Loads the link and the providers, and says if the link doesn't work. */
function useLink(token: string) {
  const [link, setLink] = useState<LinkInfo | 'loading' | { problem: string; reason: string }>('loading');
  const [providers, setProviders] = useState<SignInProvider[]>([]);
  useEffect(() => {
    describeLink(token).then(setLink, (failure: unknown) =>
      setLink({ problem: passkeyMessage(failure), reason: failure instanceof PasskeyError ? failure.reason : 'failed' }),
    );
    // Without them, there's still the passkey.
    listSignInProviders().then(setProviders, () => setProviders([]));
  }, [token]);
  return { link, providers };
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
  const { link, providers } = useLink(token);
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
  if ('problem' in link) {
    return (
      <LinkCard title="Set up Glint">
        <Alert color="orange" title="This setup link doesn't work">
          {link.reason === 'set_up' || link.reason === 'link_used' ? (
            <>Glint is set up already. </>
          ) : (
            <>
              {link.problem} Whoever installed Glint can run <Code>glint setup-link</Code> again to get a new one.{' '}
            </>
          )}
          <Anchor href="/">Sign in</Anchor>
        </Alert>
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
        <Alert color="red" title="Glint isn't set up yet">
          {passkey.problem}
        </Alert>
      )}
      <form onSubmit={submit}>
        <Stack>
          <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} required maxLength={100} />
          <TextInput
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
  const { link, providers } = useLink(token);
  const passkey = usePasskeyButton(() => createPasskey({ purpose: 'link', token }));

  if (link === 'loading') {
    return (
      <LinkCard title="Add a way to sign in">
        <Loader size="sm" aria-label="Checking the link" />
      </LinkCard>
    );
  }
  if ('problem' in link) {
    return (
      <LinkCard title="Add a way to sign in">
        <Alert color="orange" title="This sign-in link doesn't work">
          {link.problem} Ask an admin to make a new one. <Anchor href="/">Sign in</Anchor>
        </Alert>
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
        <Alert color="red" title="Nothing was added">
          {passkey.problem}
        </Alert>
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
