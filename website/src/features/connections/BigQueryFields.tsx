import { Button, FileButton, Group, Input, List, NumberInput, Paper, Text, Textarea, TextInput } from '@mantine/core';
import { useState } from 'react';

import { Callout } from '../../components/Callout';
import type { ConnectionForm } from './connectionForm';
import { maxKeyLength, readServiceAccountKey } from './serviceAccountKey';

interface Props {
  form: ConnectionForm;
  /** The service account whose key is stored, when editing. */
  storedAccount?: string;
}

export function BigQueryFields({ form, storedAccount }: Props) {
  // The project that a key filled in, which another key may replace.
  const [filledIn, setFilledIn] = useState('');

  function changeKey(text: string) {
    const key = readServiceAccountKey(text);
    form.setFieldValue('serviceAccountKey', text);
    form.clearFieldError('serviceAccountKey');
    // The project follows the key until someone types another.
    if (key.ok && form.values.project === filledIn) {
      form.setFieldValue('project', key.project);
      setFilledIn(key.project);
    }
  }

  return (
    <>
      <KeyField
        value={form.values.serviceAccountKey}
        error={form.errors.serviceAccountKey}
        storedAccount={storedAccount}
        onChange={changeKey}
      />
      <TextInput
        label="Project"
        description="The ID of the Google Cloud project where queries run and are billed"
        autoComplete="off"
        {...form.getInputProps('project')}
      />
      <NumberInput
        label="Most data one query can read"
        description="BigQuery charges for the data queries read. It refuses one that would read more than this, at no charge. Leave this empty for no limit."
        suffix=" GB"
        min={0}
        decimalScale={2}
        thousandSeparator=","
        hideControls
        styles={{ wrapper: { maxWidth: 200 } }}
        {...form.getInputProps('maxGigabytes')}
      />
      <Input.Wrapper
        label="Queries at once"
        labelElement="div"
        description="Not limited for BigQuery, which can't be slowed down in the same way. Google runs its queries on its own machines, and lines them up itself when there are many. To keep costs down, limit the data a query can read."
      />
    </>
  );
}

interface KeyFieldProps {
  value: string;
  error?: React.ReactNode;
  storedAccount?: string;
  onChange: (text: string) => void;
}

/** One box to paste a key into or drop its file on. A valid key is replaced by whose it is, so it doesn't stay on screen. */
function KeyField({ value, error, storedAccount, onChange }: KeyFieldProps) {
  const [replacing, setReplacing] = useState(false);
  const key = readServiceAccountKey(value);
  const account = key.ok ? key.email : value === '' && !replacing ? storedAccount : undefined;

  async function read(file: File | null | undefined) {
    if (file) {
      // A huge file is refused for its length, so there's no need to read it all.
      onChange(await file.slice(0, maxKeyLength + 1).text());
    }
  }

  if (account !== undefined) {
    return (
      <Input.Wrapper label="Service account key" labelElement="div" error={error}>
        <Paper withBorder px="sm" py="xs">
          <Group justify="space-between" wrap="nowrap">
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
              {account}
            </Text>
            <Button
              size="compact-sm"
              variant="subtle"
              onClick={() => {
                setReplacing(true);
                onChange('');
              }}
            >
              Replace
            </Button>
          </Group>
        </Paper>
      </Input.Wrapper>
    );
  }
  return (
    <div>
      <Textarea
        label="Service account key"
        description="Paste the JSON key, drop its file here, or choose the file"
        placeholder={'{ "type": "service_account", … }'}
        rows={4}
        autoComplete="off"
        spellCheck={false}
        value={value}
        error={error ?? (value.trim() !== '' && !key.ok && key.problem)}
        onChange={(event) => onChange(event.currentTarget.value)}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          const file = event.dataTransfer.files[0];
          // Dropped text goes in as usual.
          if (file) {
            event.preventDefault();
            void read(file);
          }
        }}
      />
      <Group gap="xs" mt="xs">
        <FileButton onChange={(file) => void read(file)} accept="application/json,.json">
          {(props) => (
            <Button {...props} size="compact-sm" variant="default">
              Choose file
            </Button>
          )}
        </FileButton>
        {storedAccount !== undefined && (
          <Button
            size="compact-sm"
            variant="subtle"
            onClick={() => {
              setReplacing(false);
              onChange('');
            }}
          >
            Keep the current key
          </Button>
        )}
      </Group>
    </div>
  );
}

export function ReadOnlyServiceAccount() {
  return (
    <Callout kind="info" title="Use a service account that can only read">
      <Text size="sm">Glint only runs read-only queries. In Google Cloud, someone who manages the project can:</Text>
      <List type="ordered" size="sm" my="xs" spacing={4}>
        <List.Item>Create a service account under IAM &amp; Admin › Service Accounts.</List.Item>
        <List.Item>
          Give it the role <b>BigQuery Job User</b> on the project, so it can run queries.
        </List.Item>
        <List.Item>
          Give it the role <b>BigQuery Data Viewer</b> on the project, or on only the datasets Glint should see.
        </List.Item>
        <List.Item>Open its Keys tab, and add a new JSON key.</List.Item>
      </List>
      <Text size="sm">
        Some organizations block making keys. Their Google Cloud admin can allow it for one project.
      </Text>
    </Callout>
  );
}
