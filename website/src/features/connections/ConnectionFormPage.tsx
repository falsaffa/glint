import {
  Alert,
  Anchor,
  Button,
  Code,
  Group,
  Loader,
  NumberInput,
  PasswordInput,
  Select,
  Spoiler,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { connectionClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { SslMode } from '../../gen/glint/v1/connection_pb';
import { useAppDispatch } from '../../store';
import { fetchConnections, type Connection } from './connectionsSlice';
import { useConnections } from './useConnections';

const sslModes = [
  { value: String(SslMode.PREFER), label: 'Prefer: use SSL if the server supports it' },
  { value: String(SslMode.REQUIRE), label: 'Require: always use SSL' },
  { value: String(SslMode.VERIFY_FULL), label: "Verify: require SSL and check the server's certificate" },
  { value: String(SslMode.DISABLE), label: 'Disable: never use SSL' },
];

const timeZones = [...new Set(['UTC', ...Intl.supportedValuesOf('timeZone')])];

const readOnlyUserSql = `CREATE ROLE glint_reader LOGIN PASSWORD 'choose-a-password';

-- Repeat these for each schema Glint should see.
GRANT USAGE ON SCHEMA public TO glint_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO glint_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO glint_reader;`;

export function ConnectionFormPage() {
  const { connectionId } = useParams();
  const { items, error } = useConnections();
  if (connectionId === undefined) {
    return <ConnectionForm />;
  }
  if (items === null) {
    return error ? <Alert color="red">{error}</Alert> : <Loader aria-label="Loading connection" />;
  }
  const connection = items.find((c) => c.id === connectionId);
  if (!connection) {
    return (
      <Alert color="red" title="This connection doesn't exist">
        <Anchor component={Link} to="/settings/connections">
          See all connections
        </Anchor>
      </Alert>
    );
  }
  return <ConnectionForm key={connection.id} existing={connection} />;
}

function ConnectionForm({ existing }: { existing?: Connection }) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<'testing' | 'saving' | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; canWrite?: boolean; message?: string } | null>(null);
  const form = useForm({
    initialValues: {
      name: existing?.name ?? '',
      host: existing?.host ?? '',
      port: (existing?.port ?? 5432) as number | string,
      database: existing?.database ?? '',
      username: existing?.username ?? '',
      password: '',
      sslMode: String(existing?.sslMode ?? SslMode.PREFER),
      timeZone: existing?.timeZone || 'UTC',
    },
    validate: {
      name: (value) => (value.trim() ? null : 'Enter a name'),
      host: (value) => (value.trim() ? null : 'Enter a host'),
      port: (value) => (Number(value) >= 1 ? null : 'Enter a port'),
      database: (value) => (value ? null : 'Enter a database'),
      username: (value) => (value ? null : 'Enter a username'),
    },
    // A result says nothing about details that were edited since.
    onValuesChange: () => setOutcome(null),
  });

  function input(values: typeof form.values) {
    return { ...values, port: Number(values.port), sslMode: Number(values.sslMode) as SslMode };
  }

  async function test(values: typeof form.values) {
    setBusy('testing');
    setOutcome(null);
    try {
      const { canWrite } = await connectionClient.testConnection({ id: existing?.id ?? '', input: input(values) });
      setOutcome({ ok: true, canWrite });
    } catch (error) {
      setOutcome({ ok: false, message: errorMessage(error) });
    }
    setBusy(null);
  }

  async function save(values: typeof form.values) {
    setBusy('saving');
    setOutcome(null);
    try {
      if (existing) {
        await connectionClient.updateConnection({ id: existing.id, input: input(values) });
      } else {
        await connectionClient.createConnection({ input: input(values) });
      }
    } catch (error) {
      setOutcome({ ok: false, message: errorMessage(error) });
      setBusy(null);
      return;
    }
    await dispatch(fetchConnections());
    await navigate('/settings/connections');
  }

  return (
    <Stack maw={560}>
      <Title order={2}>{existing ? `Edit ${existing.name}` : 'Add a Postgres connection'}</Title>
      <form onSubmit={form.onSubmit((values) => void save(values))} noValidate>
        <Stack>
          <TextInput label="Name" description="What your team calls this database" {...form.getInputProps('name')} />
          <Group align="flex-start" grow preventGrowOverflow={false}>
            <TextInput label="Host" {...form.getInputProps('host')} />
            <NumberInput
              label="Port"
              min={1}
              max={65535}
              allowDecimal={false}
              hideControls
              thousandSeparator=""
              maw={110}
              {...form.getInputProps('port')}
            />
          </Group>
          <TextInput label="Database" {...form.getInputProps('database')} />
          <TextInput label="Username" autoComplete="off" {...form.getInputProps('username')} />
          <PasswordInput
            label="Password"
            description={existing && 'Leave empty to keep the current password'}
            autoComplete="new-password"
            {...form.getInputProps('password')}
          />
          <Select label="SSL" data={sslModes} allowDeselect={false} {...form.getInputProps('sslMode')} />
          <Select
            label="Time zone"
            description="Where the data's days start. Filters such as “This month” use it."
            data={timeZones}
            searchable
            allowDeselect={false}
            {...form.getInputProps('timeZone')}
          />
          <Alert color="blue" title="Use a read-only database user">
            <Text size="sm">
              Glint only runs read-only queries. A read-only user adds protection on the database&apos;s side.
            </Text>
            <Spoiler maxHeight={0} showLabel="Show the SQL to create one" hideLabel="Hide the SQL">
              <Code block my="xs">
                {readOnlyUserSql}
              </Code>
            </Spoiler>
          </Alert>
          {outcome && !outcome.ok && (
            <Alert color="red" title={busy === null ? "That didn't work" : undefined}>
              {outcome.message}
            </Alert>
          )}
          {outcome?.ok && (
            <Alert color={outcome.canWrite ? 'yellow' : 'green'} title="Glint can connect">
              {outcome.canWrite && "This user can change data. Glint won't, but a read-only user is safer."}
            </Alert>
          )}
          <Group>
            <Button type="submit" loading={busy === 'saving'} disabled={busy === 'testing'}>
              {existing ? 'Save changes' : 'Add connection'}
            </Button>
            <Button
              variant="default"
              loading={busy === 'testing'}
              disabled={busy === 'saving'}
              onClick={() => form.onSubmit((values) => void test(values))()}
            >
              Test connection
            </Button>
            <Button variant="subtle" color="gray" component={Link} to="/settings/connections">
              Cancel
            </Button>
          </Group>
        </Stack>
      </form>
    </Stack>
  );
}
