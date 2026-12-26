import { ActionIcon, Button, Group, Loader, Menu, Modal, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { timestampDate, type Timestamp } from '@bufbuild/protobuf/wkt';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';

import { accountClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { createPasskey, passkeyMessage } from '../../api/passkeys';
import { linkMessage, listSignInProviders, startLinkingProvider, type SignInProvider } from '../../api/signIn';
import { Callout } from '../../components/Callout';
import type { LinkedIdentity, Passkey } from '../../gen/glint/v1/account_pb';
import { ConnectedApps } from './ConnectedApps';

function formatDate(t: Timestamp | undefined) {
  return t ? timestampDate(t).toLocaleDateString(undefined, { dateStyle: 'medium' }) : 'Never';
}

const linkErrors: Record<string, string> = {
  identity_taken: "That account is someone else's way into Glint, so it can't be yours too.",
  signed_out: 'You were signed out before it was linked. Sign in, then try again.',
  another_account: 'That was started from another Glint account, so nothing was linked. Start again from this page.',
};

/** /account: how the signed-in person signs in, and the AI apps they allowed, which only they can change. */
export function AccountPage() {
  const [params, setParams] = useSearchParams();
  const [ways, setWays] = useState<{ passkeys: Passkey[]; identities: LinkedIdentity[] } | null>(null);
  const [providers, setProviders] = useState<SignInProvider[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [linking, setLinking] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<Passkey | null>(null);
  const [removing, setRemoving] = useState<{ kind: 'passkey'; item: Passkey } | { kind: 'identity'; item: LinkedIdentity } | null>(
    null,
  );

  const load = useCallback(
    () =>
      accountClient.listWaysIn({}).then(
        (res) => {
          setWays({ passkeys: res.passkeys, identities: res.identities });
          setLoadError(null);
        },
        (failure: unknown) => setLoadError(errorMessage(failure)),
      ),
    [],
  );

  useEffect(() => {
    void load();
    listSignInProviders().then(setProviders, () => setProviders([]));
  }, [load]);

  // Back from linking an account at the provider.
  const linked = params.get('linked');
  const linkError = params.get('link_error');
  useEffect(() => {
    if (linked) {
      notifications.show({ message: 'Your account is linked' });
      setParams({}, { replace: true });
    }
  }, [linked, setParams]);

  async function addPasskey() {
    setAdding(true);
    setProblem(null);
    try {
      await createPasskey({ purpose: 'add' });
      notifications.show({ message: 'Passkey added' });
      await load();
    } catch (failure) {
      setProblem(passkeyMessage(failure));
    }
    setAdding(false);
  }

  async function linkProvider(provider: SignInProvider) {
    setLinking(provider.name);
    setProblem(null);
    try {
      // The provider sends them back here, linked.
      window.location.assign(await startLinkingProvider(provider));
    } catch (failure) {
      setProblem(linkMessage(failure, provider));
      setLinking(null);
    }
  }

  async function act(action: () => Promise<unknown>, done: string) {
    setProblem(null);
    try {
      await action();
      notifications.show({ message: done });
    } catch (failure) {
      setProblem(errorMessage(failure));
    }
    await load();
  }

  if (ways === null) {
    return loadError ? (
      <Callout kind="error" title="Can't load your account">
        {loadError}
      </Callout>
    ) : (
      <Loader aria-label="Loading your account" />
    );
  }

  const label = (identity: LinkedIdentity) =>
    providers.find((p) => p.issuer === identity.issuer)?.label ?? identity.issuer;
  const unlinked = providers.filter((p) => !ways.identities.some((i) => i.issuer === p.issuer));

  return (
    <Stack maw={800}>
      <Title order={1} size="h2">
        Account
      </Title>
      <Text c="dimmed">How you sign in to Glint. You need at least one way, and Glint never stores a password.</Text>
      {linkError && (
        <Callout kind="error" title="Your account isn't linked" withCloseButton onClose={() => setParams({}, { replace: true })}>
          {linkErrors[linkError] ?? 'Something went wrong while linking it. Try again.'}
        </Callout>
      )}
      {problem && (
        <Callout kind="error" title="Nothing changed" withCloseButton onClose={() => setProblem(null)}>
          {problem}
        </Callout>
      )}

      <Group justify="space-between" mt="md">
        <Title order={2} size="h4">
          Passkeys
        </Title>
        <Button onClick={() => void addPasskey()} loading={adding}>
          Add a passkey
        </Button>
      </Group>
      {ways.passkeys.length === 0 ? (
        <Text size="sm" c="dimmed">
          No passkeys yet. A passkey signs you in with your fingerprint, face, or device PIN.
        </Text>
      ) : (
        <Table verticalSpacing="sm" aria-label="Passkeys">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Name</Table.Th>
              <Table.Th>Added</Table.Th>
              <Table.Th>Last used</Table.Th>
              <Table.Th aria-label="Actions" />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {ways.passkeys.map((passkey) => (
              <Table.Tr key={passkey.id}>
                <Table.Td>
                  <Text size="sm">{passkey.name}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{formatDate(passkey.createdAt)}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{formatDate(passkey.lastUsedAt)}</Text>
                </Table.Td>
                <Table.Td>
                  <Group justify="flex-end">
                    <Menu position="bottom-end">
                      <Menu.Target>
                        <ActionIcon variant="subtle" color="gray" aria-label={`Actions for ${passkey.name}`}>
                          ⋯
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item onClick={() => setRenaming(passkey)}>Rename…</Menu.Item>
                        <Menu.Item color="red" onClick={() => setRemoving({ kind: 'passkey', item: passkey })}>
                          Remove…
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}

      {(providers.length > 0 || ways.identities.length > 0) && (
        <>
          <Title order={2} size="h4" mt="md">
            Linked accounts
          </Title>
          {ways.identities.map((identity) => (
            <Group key={identity.id} justify="space-between">
              <div>
                <Text size="sm" fw={500}>
                  {label(identity)}
                </Text>
                <Text size="xs" c="dimmed">
                  {identity.email || 'No email'} · last used {formatDate(identity.lastUsedAt)}
                </Text>
              </div>
              <Button variant="default" onClick={() => setRemoving({ kind: 'identity', item: identity })}>
                Unlink…
              </Button>
            </Group>
          ))}
          {unlinked.map((provider) => (
            <Group key={provider.name} justify="space-between">
              <Text size="sm">Sign in with your {provider.label} account too.</Text>
              <Button variant="default" onClick={() => void linkProvider(provider)} loading={linking === provider.name}>
                Link your {provider.label} account
              </Button>
            </Group>
          ))}
        </>
      )}

      <ConnectedApps />

      <RenameDialog
        key={renaming?.id ?? ''}
        passkey={renaming}
        onClose={() => setRenaming(null)}
        onSave={(name) => act(() => accountClient.renamePasskey({ id: renaming!.id, name }), 'Passkey renamed')}
      />
      <Modal
        opened={removing !== null}
        onClose={() => setRemoving(null)}
        title={removing?.kind === 'identity' ? `Unlink your ${label(removing.item)} account?` : `Remove ${removing?.item.name}?`}
      >
        <Stack>
          <Text size="sm">
            {removing?.kind === 'identity'
              ? "It won't sign you in to Glint any more."
              : "It won't sign you in to Glint any more. To remove it from your device too, use your device's settings."}
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button
              color="red"
              onClick={() => {
                const target = removing!;
                setRemoving(null);
                void (target.kind === 'passkey'
                  ? act(() => accountClient.removePasskey({ id: target.item.id }), 'Passkey removed')
                  : act(() => accountClient.unlinkIdentity({ id: target.item.id }), 'Account unlinked'));
              }}
            >
              {removing?.kind === 'identity' ? 'Unlink' : 'Remove'}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

function RenameDialog({
  passkey,
  onClose,
  onSave,
}: {
  passkey: Passkey | null;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(passkey?.name ?? '');
  function submit(event: FormEvent) {
    event.preventDefault();
    onClose();
    void onSave(name);
  }
  return (
    <Modal opened={passkey !== null} onClose={onClose} title="Rename passkey">
      <form onSubmit={submit}>
        <Stack>
          <TextInput
            label="Name"
            description="Such as the device or app it's on"
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            required
            maxLength={100}
            data-autofocus
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={name.trim() === ''}>
              Save
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
