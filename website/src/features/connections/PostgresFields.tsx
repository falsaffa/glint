import { SslMode } from '../../gen/glint/v1/connection_pb';
import type { ConnectionForm } from './connectionForm';
import { ReadOnlyUser, ServerFields } from './ServerFields';

const readOnlyUserSql = `CREATE ROLE glint_reader LOGIN PASSWORD 'choose-a-password';

-- Repeat these for each schema Glint should see.
GRANT USAGE ON SCHEMA public TO glint_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO glint_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO glint_reader;`;

export function PostgresFields({ form, editing }: { form: ConnectionForm; editing: boolean }) {
  return (
    <ServerFields
      form={form}
      editing={editing}
      sslModes={[SslMode.REQUIRE, SslMode.VERIFY_FULL, SslMode.PREFER, SslMode.DISABLE]}
    />
  );
}

export function ReadOnlyPostgresUser() {
  return <ReadOnlyUser sql={readOnlyUserSql} />;
}
