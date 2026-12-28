import { Code, Group, NumberInput, PasswordInput, Select, Spoiler, Text, TextInput } from '@mantine/core';

import { Callout } from '../../components/Callout';
import { forPasswordManagers } from '../../design/passwordManagers';
import { SslMode } from '../../gen/glint/v1/connection_pb';
import { mostQueriesAtOnce, type ConnectionForm } from './connectionForm';

/** What each SSL mode is called. A kind of database offers those it can use. */
export const sslLabels = {
  [SslMode.REQUIRE]: 'Require: always use SSL',
  [SslMode.VERIFY_FULL]: "Verify: require SSL and check the server's certificate",
  [SslMode.PREFER]: 'Prefer: use SSL if the server supports it',
  [SslMode.DISABLE]: 'Disable: never use SSL',
};

interface Props {
  form: ConnectionForm;
  editing: boolean;
  /** In the order to offer them. */
  sslModes: (keyof typeof sslLabels)[];
  onSslMode?: (mode: string) => void;
  /** Shown under the SSL modes. */
  sslWarning?: string;
  databaseDescription?: string;
}

/** The fields of a database on a server that Glint signs in to with a username and password. */
export function ServerFields({ form, editing, sslModes, onSslMode, sslWarning, databaseDescription }: Props) {
  const sslMode = form.getInputProps('sslMode') as { value: string; onChange: (mode: string | null) => void };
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
      <TextInput label="Database" description={databaseDescription} {...form.getInputProps('database')} />
      <TextInput {...forPasswordManagers} label="Username" autoComplete="off" {...form.getInputProps('username')} />
      <PasswordInput
        label="Password"
        description={editing && 'Leave empty to keep the current password'}
        autoComplete="new-password"
        {...form.getInputProps('password')}
      />
      <Select
        label="SSL"
        data={sslModes.map((mode) => ({ value: String(mode), label: sslLabels[mode] }))}
        allowDeselect={false}
        {...sslMode}
        onChange={(mode) => {
          sslMode.onChange(mode);
          if (mode !== null) {
            onSslMode?.(mode);
          }
        }}
      />
      {sslWarning && <Callout kind="warning">{sslWarning}</Callout>}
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

/** Suggests a user that can only read, with the SQL to make one. */
export function ReadOnlyUser({ sql }: { sql: string }) {
  return (
    <Callout kind="info" title="Use a read-only database user">
      <Text size="sm">
        Glint only runs read-only queries. A read-only user adds protection on the database&apos;s side.
      </Text>
      <Spoiler maxHeight={0} showLabel="Show the SQL to create one" hideLabel="Hide the SQL">
        <Code block my="xs">
          {sql}
        </Code>
      </Spoiler>
    </Callout>
  );
}
