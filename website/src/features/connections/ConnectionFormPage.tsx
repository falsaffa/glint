import {
  Anchor,
  Button,
  Group,
  Input,
  Loader,
  SegmentedControl,
  Select,
  Stack,
  TextInput,
  Title,
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { connectionClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import type { TestConnectionResponse } from '../../gen/glint/v1/connection_pb';
import { useAppDispatch } from '../../store';
import { BigQueryFields, ReadOnlyServiceAccount } from './BigQueryFields';
import { ClickHouseFields, ReadOnlyClickHouseUser } from './ClickHouseFields';
import {
  bigQueryValues,
  commonValues,
  mongoValues,
  serverStarts,
  serverValues,
  toInput,
  validate,
  type FormValues,
} from './connectionForm';
import { fetchConnections, type Connection } from './connectionsSlice';
import { MongoFields, ReadOnlyMongoUser } from './MongoFields';
import { PostgresFields, ReadOnlyPostgresUser } from './PostgresFields';
import { useConnections } from './useConnections';

const timeZones = [...new Set(['UTC', ...Intl.supportedValuesOf('timeZone')])];

export function ConnectionFormPage() {
  const { connectionId } = useParams();
  const { items, error } = useConnections();
  if (connectionId === undefined) {
    return <ConnectionForm />;
  }
  if (items === null) {
    return error ? <Callout kind="error">{error}</Callout> : <Loader aria-label="Loading connection" />;
  }
  const connection = items.find((c) => c.id === connectionId);
  if (!connection) {
    return (
      <Callout kind="error" title="This connection doesn't exist">
        <Anchor component={Link} to="/settings/connections">
          See all connections
        </Anchor>
      </Callout>
    );
  }
  return <ConnectionForm key={connection.id} existing={connection} />;
}

function ConnectionForm({ existing }: { existing?: Connection }) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<'testing' | 'saving' | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; warning?: string; message?: string } | null>(null);
  const form = useForm<FormValues>({
    initialValues: {
      ...commonValues(existing),
      ...serverValues(existing),
      ...bigQueryValues(existing),
      ...mongoValues(existing),
    },
    validate: (values) => validate(values, existing),
    // A result says nothing about details that were edited since.
    onValuesChange: () => setOutcome(null),
  });
  const { kind } = form.values;
  // Each kind keeps its own port, database, and SSL while someone goes back and forth.
  const [ofKinds, setOfKinds] = useState(serverStarts);

  function changeKind(next: Connection['kind']) {
    const { port, database, sslMode } = form.values;
    const kept = kind === 'bigquery' ? ofKinds : { ...ofKinds, [kind]: { port, database, sslMode } };
    setOfKinds(kept);
    form.setValues({ kind: next, ...(next !== 'bigquery' && kept[next]) });
    form.clearErrors();
  }

  async function test(values: FormValues) {
    setBusy('testing');
    setOutcome(null);
    try {
      const report = await connectionClient.testConnection({ id: existing?.id ?? '', input: toInput(values, existing) });
      setOutcome({ ok: true, warning: warningFor(values, report) });
    } catch (error) {
      setOutcome({ ok: false, message: errorMessage(error) });
    }
    setBusy(null);
  }

  async function save(values: FormValues) {
    setBusy('saving');
    setOutcome(null);
    try {
      if (existing) {
        await connectionClient.updateConnection({ id: existing.id, input: toInput(values, existing) });
      } else {
        await connectionClient.createConnection({ input: toInput(values, existing) });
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
      <Title order={2}>{existing ? `Edit ${existing.name}` : 'Add a connection'}</Title>
      <form onSubmit={form.onSubmit((values) => void save(values))} noValidate>
        <Stack>
          {!existing && (
            <Input.Wrapper label="Database" labelElement="div" description="This can't be changed later.">
              <SegmentedControl
                aria-label="Kind of database"
                mt={4}
                data={[
                  { value: 'postgres', label: 'Postgres' },
                  { value: 'bigquery', label: 'BigQuery' },
                  { value: 'clickhouse', label: 'ClickHouse' },
                  { value: 'mongodb', label: 'MongoDB' },
                ]}
                value={kind}
                onChange={(value) => changeKind(value as Connection['kind'])}
              />
            </Input.Wrapper>
          )}
          <TextInput label="Name" description="What your team calls this database" {...form.getInputProps('name')} />
          {kind === 'postgres' && <PostgresFields form={form} editing={existing !== undefined} />}
          {kind === 'clickhouse' && <ClickHouseFields form={form} editing={existing !== undefined} />}
          {kind === 'bigquery' && <BigQueryFields form={form} storedAccount={existing?.bigquery?.serviceAccount} />}
          {kind === 'mongodb' && <MongoFields form={form} editing={existing !== undefined} />}
          <Select
            label="Time zone"
            description="Where the data's days start. Filters such as “This month” use it."
            data={timeZones}
            searchable
            allowDeselect={false}
            {...form.getInputProps('timeZone')}
          />
          {kind === 'postgres' && <ReadOnlyPostgresUser />}
          {kind === 'clickhouse' && <ReadOnlyClickHouseUser />}
          {kind === 'bigquery' && <ReadOnlyServiceAccount />}
          {kind === 'mongodb' && <ReadOnlyMongoUser database={form.values.database} address={form.values.address} />}
          {outcome && !outcome.ok && (
            <Callout kind="error" title={busy === null ? "That didn't work" : undefined}>
              {outcome.message}
            </Callout>
          )}
          {outcome?.ok && (
            <Callout kind={outcome.warning ? 'warning' : 'success'} title="Glint can connect">
              {outcome.warning}
            </Callout>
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

/** What to know about a database that Glint can reach. */
function warningFor(
  { kind, username, database, queriesAtOnce }: FormValues,
  { canWrite, seesNothing, mostConnections }: TestConnectionResponse,
): string | undefined {
  if (seesNothing) {
    if (kind === 'clickhouse') {
      return "But this user can't see any tables. Grant it SELECT on each database Glint should see.";
    }
    if (kind === 'mongodb') {
      return `But ${username} can't read any collections in ${database.trim()}. Give it the read role on that database, or add collections to it.`;
    }
    return "But this service account can't see any datasets. Give it the role BigQuery Data Viewer on the project, or on the datasets Glint should see.";
  }
  const warnings: string[] = [];
  if (kind === 'postgres' && mostConnections > 0 && mostConnections < Number(queriesAtOnce)) {
    const connections = mostConnections === 1 ? '1 connection' : `${mostConnections} connections`;
    const lower = mostConnections === 1 ? '1' : `${mostConnections} or less`;
    warnings.push(
      `This database lets ${username} open ${connections}, and Glint may run ${queriesAtOnce} queries at once. Lower it to ${lower}.`,
    );
  }
  if (canWrite) {
    warnings.push(
      kind === 'bigquery'
        ? "This service account can change data. Glint won't, but one with only the two roles above is safer."
        : kind === 'mongodb'
          ? "This user can change data. Glint won't, but one with only the read role is safer."
          : "This user can change data. Glint won't, but a read-only user is safer.",
    );
  }
  return warnings.join(' ') || undefined;
}
