import { SslMode } from '../../gen/glint/v1/connection_pb';
import type { ConnectionForm } from './connectionForm';
import { ReadOnlyUser, ServerFields } from './ServerFields';

const readOnlyUserSql = `CREATE USER glint_reader IDENTIFIED BY 'choose-a-password';

-- Repeat this for each database Glint should see.
GRANT SELECT ON shop.* TO glint_reader;`;

/** ClickHouse's usual ports for HTTP, with SSL and without. */
const portFor = (sslMode: string) => (sslMode === String(SslMode.DISABLE) ? 8123 : 8443);

export function ClickHouseFields({ form, editing }: { form: ConnectionForm; editing: boolean }) {
  const { port, sslMode } = form.values;
  return (
    <ServerFields
      form={form}
      editing={editing}
      databaseDescription="SQL can name its tables on their own. Glint lists every database this user can read."
      // ClickHouse gets the password itself, so Glint has to know who the server is.
      sslModes={[SslMode.VERIFY_FULL, SslMode.DISABLE]}
      onSslMode={(mode) => {
        // The port follows, unless it's one of the server's own.
        if (Number(port) === portFor(sslMode)) {
          form.setFieldValue('port', portFor(mode));
        }
      }}
      sslWarning={
        sslMode === String(SslMode.DISABLE)
          ? 'The password and the data are sent unencrypted. Only use this on a network you trust.'
          : undefined
      }
    />
  );
}

export function ReadOnlyClickHouseUser() {
  return <ReadOnlyUser sql={readOnlyUserSql} />;
}
