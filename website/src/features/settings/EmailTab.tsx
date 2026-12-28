import {
  Button,
  Group,
  Loader,
  Modal,
  NumberInput,
  PasswordInput,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { timestampDate, type Timestamp } from '@bufbuild/protobuf/wkt';
import { useEffect, useState, type FormEvent } from 'react';

import { emailClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { forPasswordManagers } from '../../design/passwordManagers';
import { EmailEncryption, type EmailSettings } from '../../gen/glint/v1/email_pb';

const encryptions = [
  { value: String(EmailEncryption.STARTTLS), label: 'STARTTLS: turn on encryption after connecting' },
  { value: String(EmailEncryption.TLS), label: 'TLS: encrypted from the start' },
  { value: String(EmailEncryption.NONE), label: 'None: never encrypted' },
];

/** The port that mail servers usually have for each. */
const usualPorts: Record<EmailEncryption, number> = {
  [EmailEncryption.UNSPECIFIED]: 587,
  [EmailEncryption.STARTTLS]: 587,
  [EmailEncryption.TLS]: 465,
  [EmailEncryption.NONE]: 25,
};

interface Form {
  server: string;
  encryption: EmailEncryption;
  port: number | '';
  username: string;
  password: string;
  fromAddress: string;
  fromName: string;
  replyTo: string;
}

const formFrom = (settings: EmailSettings | null): Form => ({
  server: settings?.server ?? '',
  encryption: settings?.encryption ?? EmailEncryption.STARTTLS,
  port: settings?.port ?? 587,
  username: settings?.username ?? '',
  password: '',
  fromAddress: settings?.fromAddress ?? '',
  fromName: settings ? settings.fromName : 'Glint',
  replyTo: settings?.replyTo ?? '',
});

const formatTime = (t: Timestamp) => timestampDate(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Settings › Email: the mail server that Glint's email goes through. */
export function EmailTab() {
  const [loaded, setLoaded] = useState(false);
  const [settings, setSettings] = useState<EmailSettings | null>(null);
  const [logged, setLogged] = useState(false);
  const [form, setForm] = useState<Form>(formFrom(null));
  const [error, setError] = useState<{ title: string; text: string } | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | 'remove' | null>(null);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    emailClient.getEmailSettings({}).then(
      (res) => {
        setSettings(res.settings ?? null);
        setLogged(res.logged);
        setForm(formFrom(res.settings ?? null));
        setLoaded(true);
      },
      (failure: unknown) => setError({ title: "Can't load the email settings", text: errorMessage(failure) }),
    );
  }, []);

  if (!loaded) {
    return error ? (
      <Callout kind="error" title={error.title}>
        {error.text}
      </Callout>
    ) : (
      <Loader aria-label="Loading email settings" />
    );
  }

  const saved = formFrom(settings);
  const changed = (Object.keys(form) as (keyof Form)[]).some((key) => form[key] !== saved[key]);
  const signsIn = form.encryption !== EmailEncryption.NONE;
  const username = signsIn ? form.username.trim() : '';
  // Glint uses the saved password only for the server and username it's for.
  const hasPassword = saved.username !== '';
  const keepsPassword =
    hasPassword &&
    saved.server === form.server.trim() &&
    saved.port === form.port &&
    saved.encryption === form.encryption &&
    saved.username === username;

  const set = (change: Partial<Form>) => setForm((now) => ({ ...now, ...change }));

  /** Runs one of the buttons, and shows how it went. */
  async function act(what: 'save' | 'test' | 'remove', failed: string, action: () => Promise<void>) {
    setBusy(what);
    setError(null);
    setSentTo(null);
    try {
      await action();
    } catch (failure) {
      setError({ title: failed, text: errorMessage(failure) });
    }
    setBusy(null);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void act('save', 'Nothing was saved', async () => {
      const res = await emailClient.updateEmailSettings({
        server: form.server,
        port: Number(form.port),
        encryption: form.encryption,
        username,
        password: username !== '' && form.password !== '' ? form.password : undefined,
        fromAddress: form.fromAddress,
        fromName: form.fromName,
        replyTo: form.replyTo,
      });
      setSettings(res.settings ?? null);
      setForm(formFrom(res.settings ?? null));
      setSentTo(res.sentTo);
    });
  }

  const sendTest = () =>
    act('test', "The test email wasn't sent", async () => {
      const res = await emailClient.sendTestEmail({});
      setSettings(res.settings ?? null);
      setSentTo(res.sentTo);
    });

  const remove = () =>
    act('remove', "The settings weren't removed", async () => {
      setRemoving(false);
      await emailClient.deleteEmailSettings({});
      setSettings(null);
      setForm(formFrom(null));
    });

  return (
    <Stack maw={560}>
      <Text size="sm" c="dimmed">
        Glint sends its email through your own mail server or email service: invitations, and links to add a way to sign
        in.
      </Text>
      {!settings && (
        <Callout kind="info" title="Email isn't set up">
          {logged
            ? 'Until it is, Glint writes emails to its log instead, since GLINT_EMAIL is log.'
            : "Until it is, copy each invitation's link in Settings › Users, and send it yourself."}
        </Callout>
      )}
      {settings?.problem ? (
        <Callout kind="error" title="The last email wasn't sent">
          {settings.problem}
          {settings.problemAt && (
            <Text size="xs" c="dimmed" mt={4}>
              {formatTime(settings.problemAt)}
            </Text>
          )}
        </Callout>
      ) : (
        settings?.lastSentAt && <Text size="sm">Glint last sent an email on {formatTime(settings.lastSentAt)}.</Text>
      )}
      <form onSubmit={save}>
        <Stack>
          <TextInput
            label="Server"
            placeholder="smtp.example.com"
            value={form.server}
            onChange={(e) => set({ server: e.currentTarget.value })}
            autoComplete="off"
            required
          />
          <Group align="flex-start" grow preventGrowOverflow={false}>
            <Select
              label="Encryption"
              data={encryptions}
              value={String(form.encryption)}
              onChange={(value) => {
                const encryption = Number(value) as EmailEncryption;
                // A port that someone typed stays.
                set({ encryption, port: form.port === usualPorts[form.encryption] ? usualPorts[encryption] : form.port });
              }}
              allowDeselect={false}
            />
            <NumberInput
              label="Port"
              min={1}
              max={65535}
              allowDecimal={false}
              hideControls
              thousandSeparator=""
              maw={110}
              value={form.port}
              onChange={(value) => set({ port: value === '' ? '' : Number(value) })}
              required
            />
          </Group>
          {signsIn ? (
            <>
              <TextInput
                {...forPasswordManagers}
                label="Username"
                description="Leave this and the password empty if the server lets Glint in without them."
                value={form.username}
                onChange={(e) => set({ username: e.currentTarget.value })}
                autoComplete="off"
                // Otherwise a password without one would be left out silently.
                required={form.password !== ''}
              />
              <PasswordInput
                label="Password"
                description={
                  keepsPassword
                    ? 'Leave it empty to keep the current one.'
                    : hasPassword && username !== ''
                      ? 'Enter it again, because the server, port, encryption, or username changed.'
                      : 'Glint keeps it encrypted, and never shows it again.'
                }
                value={form.password}
                onChange={(e) => set({ password: e.currentTarget.value })}
                autoComplete="new-password"
                required={username !== '' && !keepsPassword}
              />
            </>
          ) : (
            <Callout kind="warning" title="Email won't be encrypted">
              Others on the network could read invitation and sign-in links, and use them. Choose this only for a mail
              server on the same private network. Glint can&apos;t sign in to it, since that would show the password too.
            </Callout>
          )}
          <TextInput
            label="From address"
            description="One the server lets this account send from"
            placeholder="glint@example.com"
            type="email"
            value={form.fromAddress}
            onChange={(e) => set({ fromAddress: e.currentTarget.value })}
            required
          />
          <TextInput
            label="From name"
            value={form.fromName}
            onChange={(e) => set({ fromName: e.currentTarget.value })}
            maxLength={100}
          />
          <TextInput
            label="Reply-to address"
            description="Optional. Replies go to the From address without it."
            type="email"
            value={form.replyTo}
            onChange={(e) => set({ replyTo: e.currentTarget.value })}
          />
          {error && (
            <Callout kind="error" title={error.title}>
              {error.text}
            </Callout>
          )}
          {sentTo && (
            <Callout kind="success" title={`Sent a test email to ${sentTo}`}>
              Check that it arrived, and look in spam too. The mail server took it, but only the inbox shows that it was
              delivered.
            </Callout>
          )}
          <Group>
            <Button type="submit" loading={busy === 'save'} disabled={busy !== null || (settings !== null && !changed)}>
              Save and send a test email
            </Button>
            {settings && (
              <>
                <Button
                  variant="default"
                  loading={busy === 'test'}
                  // It goes out with the saved settings, not with what's typed.
                  disabled={busy !== null || changed}
                  onClick={() => void sendTest()}
                >
                  Send a test email
                </Button>
                <Button variant="subtle" color="red" disabled={busy !== null} onClick={() => setRemoving(true)}>
                  Remove…
                </Button>
              </>
            )}
          </Group>
        </Stack>
      </form>
      <Modal opened={removing} onClose={() => setRemoving(false)} title="Remove the email settings?">
        <Stack>
          <Text size="sm">
            Glint forgets the mail server and its password, and sends no email until it&apos;s set up again. You can
            still copy links in Settings › Users.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setRemoving(false)}>
              Cancel
            </Button>
            <Button color="red" onClick={() => void remove()}>
              Remove
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
