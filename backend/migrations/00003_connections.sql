-- +goose Up
CREATE TABLE connections (
    id                 uuid PRIMARY KEY,
    name               text NOT NULL UNIQUE,
    host               text NOT NULL,
    port               integer NOT NULL,
    database_name      text NOT NULL,
    username           text NOT NULL,
    password_encrypted bytea NOT NULL,
    ssl_mode           text NOT NULL CHECK (ssl_mode IN ('disable', 'prefer', 'require', 'verify-full')),
    sync_state         text NOT NULL DEFAULT 'pending' CHECK (sync_state IN ('pending', 'running', 'succeeded', 'failed')),
    sync_error         text NOT NULL DEFAULT '',
    synced_at          timestamptz,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now()
);

-- Tables and columns that disappear from the source are kept with removed_at
-- set, because metrics and segments will refer to them.
CREATE TABLE source_tables (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    connection_id uuid NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
    schema_name   text NOT NULL,
    name          text NOT NULL,
    kind          text NOT NULL CHECK (kind IN ('table', 'view', 'materialized_view', 'foreign_table')),
    comment       text NOT NULL,
    removed_at    timestamptz,
    UNIQUE (connection_id, schema_name, name)
);

CREATE TABLE source_columns (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    table_id             uuid NOT NULL REFERENCES source_tables (id) ON DELETE CASCADE,
    name                 text NOT NULL,
    data_type            text NOT NULL,
    nullable             boolean NOT NULL,
    position             integer NOT NULL,
    primary_key_position integer,
    comment              text NOT NULL,
    removed_at           timestamptz,
    UNIQUE (table_id, name)
);

-- Nothing refers to foreign keys, so each sync replaces them.
CREATE TABLE source_foreign_keys (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    table_id        uuid NOT NULL REFERENCES source_tables (id) ON DELETE CASCADE,
    name            text NOT NULL,
    columns         text[] NOT NULL,
    target_table_id uuid NOT NULL REFERENCES source_tables (id) ON DELETE CASCADE,
    target_columns  text[] NOT NULL,
    UNIQUE (table_id, name)
);

CREATE INDEX source_foreign_keys_target_table_id_idx ON source_foreign_keys (target_table_id);

-- +goose Down
DROP TABLE source_foreign_keys;
DROP TABLE source_columns;
DROP TABLE source_tables;
DROP TABLE connections;
