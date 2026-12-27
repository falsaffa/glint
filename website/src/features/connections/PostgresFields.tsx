import { Code, Group, NumberInput, PasswordInput, Select, Spoiler, Text, TextInput } from '@mantine/core';

import { Callout } from '../../components/Callout';
import { forPasswordManagers } from '../../design/passwordManagers';
import { SslMode } from '../../gen/glint/v1/connection_pb';
import { mostQueriesAtOnce, type ConnectionForm } from './connectionForm';

const sslModes = [
  { value: String(SslMode.REQUIRE), label: 'Require: always use SSL' },
  { value: String(SslMode.VERIFY_FULL), label: "Verify: require SSL and check the server's certificate" },
  { value: String(SslMode.PREFER), label: 'Prefer: use SSL if the server supports it' },
  { value: String(SslMode.DISABLE), label: 'Disable: never use SSL' },
];

const readOnlyUserSql = `CREATE ROLE glint_reader LOGIN PASSWORD 'choose-a-password';

-- Repeat these for each schema Glint should see.
GRANT USAGE ON SCHEMA public TO glint_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO glint_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO glint_reader;`;

export function PostgresFields({ form, editing }: { form: ConnectionForm; editing: boolean }) {
  return (
    <>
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
      <TextInput {...forPasswordManagers} label="Username" autoComplete="off" {...form.getInputProps('username')} />
      <PasswordInput
        label="Password"
        description={editing && 'Leave empty to keep the current password'}
        autoComplete="new-password"
        {...form.getInputProps('password')}
      />
      <Select label="SSL" data={sslModes} allowDeselect={false} {...form.getInputProps('sslMode')} />
      <NumberInput
        label="Queries at once"
        description="Others wait their turn. Lower it if Glint slows the database down. About twice its number of CPU cores is a good start."
        min={1}
        max={mostQueriesAtOnce}
        allowDecimal={false}
        styles={{ wrapper: { maxWidth: 110 } }}
        {...form.getInputProps('queriesAtOnce')}
      />
    </>
  );
}

export function ReadOnlyUser() {
  return (
    <Callout kind="info" title="Use a read-only database user">
      <Text size="sm">
        Glint only runs read-only queries. A read-only user adds protection on the database&apos;s side.
      </Text>
      <Spoiler maxHeight={0} showLabel="Show the SQL to create one" hideLabel="Hide the SQL">
        <Code block my="xs">
          {readOnlyUserSql}
        </Code>
      </Spoiler>
    </Callout>
  );
}
