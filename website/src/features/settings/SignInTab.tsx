import {
  ActionIcon,
  Button,
  Checkbox,
  CopyButton,
  Group,
  Loader,
  Menu,
  Modal,
  PasswordInput,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useCallback, useEffect, useState, type FormEvent } from 'react';

import { identityProviderClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { forPasswordManagers } from '../../design/passwordManagers';
import type { IdentityProvider } from '../../gen/glint/v1/identity_provider_pb';
import { roleFromProto, roleToProto, type UserRole } from '../session/sessionSlice';

/**
 * The part of a provider's addresses that comes from its name, such as
 * "acme-sso" for "Acme SSO". It never changes once the provider is added.
 */
export function providerId(name: string) {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

function people(count: number) {
  return count === 1 ? '1 person' : `${count} people`;
}

/** Settings › Sign-in: the identity providers people may sign in with, beside passkeys. */
export function SignInTab() {
  const [providers, setProviders] = useState<IdentityProvider[] | null>(null);
  const [callbackBase, setCallbackBase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<IdentityProvider | null>(null);
  const [removing, setRemoving] = useState<IdentityProvider | null>(null);
  const [scim, setScim] = useState<IdentityProvider | null>(null);
  const [scimOptions, setScimOptions] = useState<IdentityProvider | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await identityProviderClient.listIdentityProviders({});
      setProviders(res.providers);
      setCallbackBase(res.callbackBase);
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }, []);

  useEffect(() => {
    // Loading sets the state when the request finishes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function turn(provider: IdentityProvider, enabled: boolean) {
    try {
      await identityProviderClient.updateIdentityProvider({
        id: provider.id,
        name: provider.name,
        clientId: provider.clientId,
        enabled,
      });
      notifications.show({ message: enabled ? `People can sign in with ${provider.name}.` : `${provider.name} is off.` });
      await load();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  async function turnOffScim(provider: IdentityProvider) {
    try {
      await identityProviderClient.turnOffScim({ id: provider.id });
      notifications.show({ message: `${provider.name} no longer manages anyone in Glint.` });
      await load();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  if (providers === null) {
    return error ? <Callout kind="error">{error}</Callout> : <Loader aria-label="Loading identity providers" />;
  }
  return (
    <Stack maw={720}>
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <Text size="sm" c="dimmed">
          People sign in with passkeys, which Glint keeps itself. Add your company&apos;s identity provider, such as
          Okta, Microsoft Entra, Keycloak, or PocketID, to let them sign in with it too. People join by invitation,
          unless you let a provider add them through SCIM.
        </Text>
        <Button onClick={() => setAdding(true)} style={{ flexShrink: 0 }}>
          Add an identity provider
        </Button>
      </Group>
      {error && (
        <Callout kind="error" title="Nothing changed" withCloseButton onClose={() => setError(null)}>
          {error}
        </Callout>
      )}
      {providers
        .filter((provider) => provider.scimProblem !== '')
        .map((provider) => (
          <Callout key={provider.id} kind="error" title={`${provider.name} couldn't make a change through SCIM`}>
            {provider.scimProblem}
          </Callout>
        ))}
      {providers.length === 0 ? (
        <Text size="sm">No identity providers yet. People sign in with passkeys.</Text>
      ) : (
        <Table verticalSpacing="sm" aria-label="Identity providers">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Provider</Table.Th>
              <Table.Th>Sign-in</Table.Th>
              <Table.Th>People</Table.Th>
              <Table.Th>SCIM</Table.Th>
              <Table.Th aria-label="Actions" />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {providers.map((provider) => (
              <Table.Tr key={provider.id}>
                <Table.Td>
                  <Text size="sm">{provider.name}</Text>
                  <Text size="xs" c="dimmed">
                    {provider.issuer}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{provider.enabled ? 'On' : 'Off'}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{people(provider.people)}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{provider.scimEnabled ? `Manages ${people(provider.scimPeople)}` : 'Off'}</Text>
                  {provider.scimEnabled && provider.scimAddsPeople && (
                    <Text size="xs" c="dimmed">
                      Adds people as {roleFromProto(provider.scimRole) === 'editor' ? 'Editors' : 'Viewers'}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <Group justify="flex-end">
                    <Menu position="bottom-end">
                      <Menu.Target>
                        <ActionIcon variant="subtle" color="gray" aria-label={`Actions for ${provider.name}`}>
                          ⋯
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item onClick={() => setEditing(provider)}>Edit…</Menu.Item>
                        <Menu.Item onClick={() => void turn(provider, !provider.enabled)}>
                          {provider.enabled ? 'Turn off' : 'Turn on'}
                        </Menu.Item>
                        <Menu.Divider />
                        {provider.scimEnabled ? (
                          <>
                            <Menu.Item onClick={() => setScimOptions(provider)}>Who SCIM adds…</Menu.Item>
                            <Menu.Item onClick={() => setScim(provider)}>Make a new SCIM token…</Menu.Item>
                            <Menu.Item onClick={() => void turnOffScim(provider)}>Turn off SCIM</Menu.Item>
                          </>
                        ) : (
                          <Menu.Item onClick={() => setScim(provider)}>Set up SCIM…</Menu.Item>
                        )}
                        <Menu.Divider />
                        <Menu.Item color="red" onClick={() => setRemoving(provider)}>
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
      <AddDialog
        key={`add-${String(adding)}`}
        opened={adding}
        callbackBase={callbackBase}
        onClose={() => setAdding(false)}
        onAdded={async (provider) => {
          setAdding(false);
          notifications.show({ message: `People can sign in with ${provider.name}.` });
          await load();
        }}
      />
      <EditDialog
        key={`edit-${editing?.id ?? ''}`}
        provider={editing}
        onClose={() => setEditing(null)}
        onSaved={async () => {
          setEditing(null);
          await load();
        }}
      />
      <ScimDialog
        key={`scim-${scim?.id ?? ''}`}
        provider={scim}
        onClose={() => setScim(null)}
        onMade={load}
      />
      <ScimOptionsDialog
        key={`scim-options-${scimOptions?.id ?? ''}`}
        provider={scimOptions}
        onClose={() => setScimOptions(null)}
        onSaved={async () => {
          setScimOptions(null);
          await load();
        }}
      />
      <RemoveDialog
        provider={removing}
        onClose={() => setRemoving(null)}
        onRemoved={async () => {
          setRemoving(null);
          await load();
        }}
      />
    </Stack>
  );
}

/** Where the provider sends people back to, for registering Glint there. */
function Callback({ url }: { url: string }) {
  return (
    <Stack gap={4}>
      <Copyable label="Callback" value={url} />
      <Text size="xs" c="dimmed">
        Register Glint at the provider as a web app with this callback, and the scopes openid, profile, and email.
      </Text>
    </Stack>
  );
}

function AddDialog({
  opened,
  callbackBase,
  onClose,
  onAdded,
}: {
  opened: boolean;
  callbackBase: string;
  onClose: () => void;
  onAdded: (provider: IdentityProvider) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [issuer, setIssuer] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = providerId(name);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim() !== '' && id === '') {
      setProblem('Give the provider a name with some letters or digits, for its addresses.');
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const res = await identityProviderClient.createIdentityProvider({ id, name, issuer, clientId, clientSecret });
      if (res.provider) {
        await onAdded(res.provider);
      }
    } catch (failure) {
      setProblem(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal opened={opened} onClose={onClose} title="Add an identity provider" size="lg">
      <form onSubmit={(event) => void submit(event)}>
        <Stack>
          <TextInput
            label="Name"
            description="Shown on its buttons, such as “Sign in with Acme SSO”"
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            maxLength={40}
            required
            data-autofocus
          />
          <Callback url={`${callbackBase}${id || '…'}/callback`} />
          <TextInput
            label="Issuer"
            description="The provider's address, from its settings for Glint"
            placeholder="https://acme.okta.com"
            value={issuer}
            onChange={(e) => setIssuer(e.currentTarget.value)}
            required
          />
          <TextInput
            {...forPasswordManagers}
            label="Client ID"
            value={clientId}
            onChange={(e) => setClientId(e.currentTarget.value)}
            required
          />
          <PasswordInput
            label="Client secret"
            description="Glint keeps it encrypted, and never shows it again."
            value={clientSecret}
            onChange={(e) => setClientSecret(e.currentTarget.value)}
            required
          />
          {problem && (
            <Callout kind="error" title="The provider wasn't added">
              {problem}
            </Callout>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Add provider
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

function EditDialog({
  provider,
  onClose,
  onSaved,
}: {
  provider: IdentityProvider | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(provider?.name ?? '');
  const [clientId, setClientId] = useState(provider?.clientId ?? '');
  const [clientSecret, setClientSecret] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!provider) {
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await identityProviderClient.updateIdentityProvider({
        id: provider.id,
        name,
        clientId,
        clientSecret: clientSecret === '' ? undefined : clientSecret,
        enabled: provider.enabled,
      });
      await onSaved();
    } catch (failure) {
      setProblem(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal opened={provider !== null} onClose={onClose} title={`Edit ${provider?.name ?? ''}`} size="lg">
      <form onSubmit={(event) => void submit(event)}>
        <Stack>
          <TextInput
            label="Name"
            description="Shown on its buttons. Its addresses stay as they are."
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            maxLength={40}
            required
            data-autofocus
          />
          <Callback url={provider?.callbackUrl ?? ''} />
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Issuer
            </Text>
            <Text size="sm">{provider?.issuer}</Text>
            <Text size="xs" c="dimmed">
              People&apos;s accounts there are tied to it, so it can&apos;t change. For another one, add a provider.
            </Text>
          </Stack>
          <TextInput {...forPasswordManagers} label="Client ID" value={clientId} onChange={(e) => setClientId(e.currentTarget.value)} required />
          <PasswordInput
            label="Client secret"
            placeholder="Leave it blank to keep the one Glint has"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.currentTarget.value)}
          />
          {problem && (
            <Callout kind="error" title="Nothing changed">
              {problem}
            </Callout>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Save
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

function RemoveDialog({
  provider,
  onClose,
  onRemoved,
}: {
  provider: IdentityProvider | null;
  onClose: () => void;
  onRemoved: () => Promise<void>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function remove() {
    if (!provider) {
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await identityProviderClient.deleteIdentityProvider({ id: provider.id });
      notifications.show({ message: `${provider.name} is removed.` });
      await onRemoved();
    } catch (failure) {
      setProblem(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const stranded = provider?.onlyWayIn ?? 0;
  return (
    <Modal
      opened={provider !== null}
      onClose={() => {
        setProblem(null);
        onClose();
      }}
      title={`Remove ${provider?.name ?? ''}?`}
    >
      <Stack>
        <Text size="sm">
          People can no longer sign in with it, and their accounts there are unlinked from Glint. Adding it again
          later doesn&apos;t link them back.
        </Text>
        {stranded > 0 && (
          <Callout kind="warning" title={`${people(stranded)} sign in only with it`}>
            They need a sign-in link, from Settings › Users, to get back in.
          </Callout>
        )}
        {problem && (
          <Callout kind="error" title="Nothing changed">
            {problem}
          </Callout>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button color="red" onClick={() => void remove()} loading={busy}>
            Remove
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Copyable text, such as an address or a token to paste into the provider. */
function Copyable({ label, value }: { label: string; value: string }) {
  return (
    <Stack gap={4}>
      <Text size="sm" fw={500}>
        {label}
      </Text>
      <Group gap="xs" wrap="nowrap">
        <Text size="sm" ff="monospace" style={{ overflowWrap: 'anywhere' }} aria-label={label}>
          {value}
        </Text>
        <CopyButton value={value}>
          {({ copied, copy }) => (
            <Button size="xs" variant={copied ? 'light' : 'default'} onClick={copy} style={{ flexShrink: 0 }}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
          )}
        </CopyButton>
      </Group>
    </Stack>
  );
}

/**
 * Sets up SCIM for a provider, or replaces its token. The token is shown once,
 * here, and never again.
 */
function ScimDialog({
  provider,
  onClose,
  onMade,
}: {
  provider: IdentityProvider | null;
  onClose: () => void;
  onMade: () => Promise<void>;
}) {
  const [made, setMade] = useState<{ token: string; scimUrl: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [options, setOptions] = useState<ScimOptionValues>({ addsPeople: false, role: 'viewer' });
  const replacing = provider?.scimEnabled ?? false;

  async function make() {
    if (!provider) {
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const res = await identityProviderClient.setUpScim({
        id: provider.id,
        addsPeople: options.addsPeople,
        role: roleToProto(options.role),
      });
      setMade({ token: res.token, scimUrl: res.scimUrl });
      await onMade();
    } catch (failure) {
      setProblem(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      opened={provider !== null}
      onClose={onClose}
      title={replacing && !made ? `Make a new SCIM token for ${provider?.name ?? ''}?` : `SCIM for ${provider?.name ?? ''}`}
      size="lg"
    >
      {made ? (
        <Stack>
          <Text size="sm">
            In {provider?.name}&apos;s settings for Glint, turn on SCIM provisioning with this address and token.
          </Text>
          <Copyable label="SCIM address" value={made.scimUrl} />
          <Copyable label="Token" value={made.token} />
          <Callout kind="warning" title="Copy the token now">
            Glint keeps only a fingerprint of it, so it can&apos;t show it again.
          </Callout>
          <Group justify="flex-end">
            <Button onClick={onClose}>Done</Button>
          </Group>
        </Stack>
      ) : (
        <Stack>
          {replacing ? (
            <Text size="sm">
              The token {provider?.name} has stops working at once. It keeps managing the same people once it has the
              new one.
            </Text>
          ) : (
            <>
              <Text size="sm">
                With SCIM, when someone is unassigned from Glint or leaves your company, {provider?.name} deactivates
                them here, and signs them out. It manages the people it assigns Glint to who have an account, matched by
                email. Admins can still deactivate anyone themselves.
              </Text>
              <ScimOptions name={provider?.name ?? ''} value={options} onChange={setOptions} />
            </>
          )}
          {problem && (
            <Callout kind="error" title="Nothing changed">
              {problem}
            </Callout>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => void make()} loading={busy}>
              {replacing ? 'Make a new token' : 'Make a token'}
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

interface ScimOptionValues {
  addsPeople: boolean;
  /** Admins are made only by Admins. */
  role: Extract<UserRole, 'viewer' | 'editor'>;
}

/** Whether a provider adds people through SCIM, and as what. */
function ScimOptions({
  name,
  value,
  onChange,
}: {
  name: string;
  value: ScimOptionValues;
  onChange: (value: ScimOptionValues) => void;
}) {
  return (
    <Stack gap="xs">
      <Checkbox
        label="Add the people it assigns Glint to"
        description={`Without this, they need an invitation first. With it, everyone ${name} assigns Glint to can sign in.`}
        checked={value.addsPeople}
        onChange={(e) => onChange({ ...value, addsPeople: e.currentTarget.checked })}
      />
      {value.addsPeople && (
        <Select
          label="As"
          description="Change anyone's role later in Settings › Users. Admins make Admins themselves."
          data={[
            { value: 'viewer', label: 'Viewers' },
            { value: 'editor', label: 'Editors' },
          ]}
          value={value.role}
          onChange={(next) => next && onChange({ ...value, role: next as ScimOptionValues['role'] })}
          allowDeselect={false}
          w={220}
          ml={32}
          comboboxProps={{ withinPortal: true }}
        />
      )}
    </Stack>
  );
}

function ScimOptionsDialog({
  provider,
  onClose,
  onSaved,
}: {
  provider: IdentityProvider | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [options, setOptions] = useState<ScimOptionValues>({
    addsPeople: provider?.scimAddsPeople ?? false,
    role: provider && roleFromProto(provider.scimRole) === 'editor' ? 'editor' : 'viewer',
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!provider) {
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await identityProviderClient.updateScim({
        id: provider.id,
        addsPeople: options.addsPeople,
        role: roleToProto(options.role),
      });
      await onSaved();
    } catch (failure) {
      setProblem(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal opened={provider !== null} onClose={onClose} title={`Who ${provider?.name ?? ''} adds through SCIM`} size="lg">
      <form onSubmit={(event) => void save(event)}>
        <Stack>
          <ScimOptions name={provider?.name ?? ''} value={options} onChange={setOptions} />
          {problem && (
            <Callout kind="error" title="Nothing changed">
              {problem}
            </Callout>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Save
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
