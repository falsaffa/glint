import { Code, List, NumberInput, PasswordInput, Select, Spoiler, Text, TextInput } from '@mantine/core';
import { useState } from 'react';

import { Callout } from '../../components/Callout';
import { MongoReadFrom, MongoTls } from '../../gen/glint/v1/connection_pb';
import { isSrv, mostQueriesAtOnce, type ConnectionForm } from './connectionForm';
import { readConnectionString } from './mongoConnectionString';

const tlsModes = [
  { value: String(MongoTls.VERIFY), label: "Verify: use TLS and check the server's certificate" },
  { value: String(MongoTls.REQUIRE), label: 'Require: use TLS without checking the certificate' },
  { value: String(MongoTls.OFF), label: 'Off: never use TLS' },
];

const readFrom = [
  { value: String(MongoReadFrom.SECONDARY_PREFERRED), label: 'A secondary when there is one' },
  { value: String(MongoReadFrom.PRIMARY), label: 'The primary' },
];

export function MongoFields({ form, editing }: { form: ConnectionForm; editing: boolean }) {
  // The pasted string stays out of the form's values, and leaves once it's read.
  const [pasted, setPasted] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [filledIn, setFilledIn] = useState(false);

  function paste(text: string) {
    setFilledIn(false);
    if (text.trim() === '') {
      setPasted('');
      setProblem(null);
      return;
    }
    const read = readConnectionString(text);
    if (!read.ok) {
      setPasted(text);
      setProblem(read.problem);
      return;
    }
    const { settings } = read;
    // Only what the string names changes. Options it leaves out are the defaults.
    form.setValues({
      address: settings.address,
      ...(settings.username !== undefined && { username: settings.username }),
      ...(settings.password !== undefined && { password: settings.password }),
      ...(settings.database !== undefined && { database: settings.database }),
      authDatabase: settings.authDatabase ?? 'admin',
      replicaSet: settings.replicaSet ?? '',
      // Without the option, mongodb+srv:// means Verify, and the form's choice stays for others.
      tls: String(settings.tls ?? (isSrv(settings.address) ? MongoTls.VERIFY : form.values.tls)),
      readFrom: String(settings.readFrom ?? MongoReadFrom.SECONDARY_PREFERRED),
    });
    form.clearErrors();
    setPasted('');
    setProblem(null);
    setFilledIn(true);
  }

  const srv = isSrv(form.values.address);
  return (
    <>
      <TextInput
        label="Connection string"
        description={
          filledIn
            ? 'Filled in the fields below. The connection string itself isn’t kept.'
            : 'Optional. Paste one, such as from Atlas’s Connect button, to fill in the fields below.'
        }
        placeholder="mongodb+srv://glint_reader:<password>@cluster0.abcd.mongodb.net/"
        autoComplete="off"
        spellCheck={false}
        value={pasted}
        error={problem}
        onChange={(event) => paste(event.currentTarget.value)}
      />
      <TextInput
        label="Address"
        description="mongodb+srv:// and a host name, or host:port, with commas between several"
        placeholder="mongodb+srv://cluster0.abcd.mongodb.net"
        autoComplete="off"
        spellCheck={false}
        {...form.getInputProps('address')}
      />
      <TextInput label="Database" description="The one database that Glint reads" {...form.getInputProps('database')} />
      <TextInput label="Username" autoComplete="off" {...form.getInputProps('username')} />
      <PasswordInput
        label="Password"
        description={editing && 'Leave empty to keep the current password'}
        autoComplete="new-password"
        {...form.getInputProps('password')}
      />
      <TextInput
        label="Sign-in database"
        description="Where the user is defined. On Atlas, it's admin."
        autoComplete="off"
        {...form.getInputProps('authDatabase')}
      />
      <Select
        label="TLS"
        description={srv ? 'A mongodb+srv:// address always checks the certificate.' : undefined}
        data={tlsModes}
        allowDeselect={false}
        {...form.getInputProps('tls')}
      />
      <TextInput
        label="Replica set"
        description={srv ? 'Leave empty: a mongodb+srv:// address names it.' : 'Its name, if the server is in one'}
        autoComplete="off"
        {...form.getInputProps('replicaSet')}
      />
      <Select
        label="Read from"
        description="A secondary keeps Glint's queries off the server that takes your application's writes. Its results can be a few seconds behind."
        data={readFrom}
        allowDeselect={false}
        {...form.getInputProps('readFrom')}
      />
      <NumberInput
        label="Queries at once"
        description="Others wait their turn. Lower it if Glint slows the database down."
        min={1}
        max={mostQueriesAtOnce}
        allowDecimal={false}
        styles={{ wrapper: { maxWidth: 110 } }}
        {...form.getInputProps('queriesAtOnce')}
      />
    </>
  );
}

/** The shell's command for a user that can only read the one database. */
function readerCommand(database: string) {
  return `use admin
db.createUser({
  user: "glint_reader",
  pwd: passwordPrompt(),
  roles: [{ role: "read", db: ${JSON.stringify(database || 'your_database')} }]
})`;
}

export function ReadOnlyMongoUser({ database, address }: { database: string; address: string }) {
  const atlas = address.toLowerCase().includes('.mongodb.net');
  return (
    <Callout kind="info" title="Use a user that can only read">
      <Text size="sm">
        Glint only runs read-only queries. A user with only the built-in <b>read</b> role on this database adds
        protection on the database&apos;s side.
      </Text>
      <Spoiler maxHeight={0} showLabel="Show the command to create one" hideLabel="Hide the command">
        <Code block my="xs">
          {readerCommand(database.trim())}
        </Code>
      </Spoiler>
      <Spoiler maxHeight={0} showLabel="Show the steps on Atlas" hideLabel="Hide the steps">
        <List type="ordered" size="sm" my="xs" spacing={4}>
          <List.Item>Open Database Access, and add a new database user with a password.</List.Item>
          <List.Item>
            Under Database User Privileges, add the specific privilege <b>read</b> on this database.
          </List.Item>
          <List.Item>Under Network Access, add the address of Glint&apos;s server to the IP access list.</List.Item>
        </List>
      </Spoiler>
      {atlas && (
        <Text size="sm">Atlas only accepts connections from the addresses on the cluster&apos;s IP access list.</Text>
      )}
    </Callout>
  );
}
