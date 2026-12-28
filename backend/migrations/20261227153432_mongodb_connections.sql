-- +goose Up
-- A connection can be to MongoDB. Its address goes in host, and can be a
-- mongodb+srv:// address or several host:port pairs, so it has no port. Its
-- database, username, and password are kept as Postgres's are.
ALTER TABLE connections DROP CONSTRAINT connections_kind_check;
ALTER TABLE connections ADD CONSTRAINT connections_kind_check CHECK (kind IN ('postgres', 'bigquery', 'clickhouse', 'mongodb'));
ALTER TABLE connections
    -- Where the user is defined.
    ADD COLUMN auth_database text,
    ADD COLUMN tls_mode text CHECK (tls_mode IN ('verify', 'require', 'off')),
    ADD COLUMN read_from text CHECK (read_from IN ('secondary_preferred', 'primary')),
    -- Null when the address doesn't need one.
    ADD COLUMN replica_set text CHECK (replica_set <> ''),
    DROP CONSTRAINT connections_details_check,
    ADD CONSTRAINT connections_details_check CHECK (
        CASE
            WHEN kind IN ('postgres', 'clickhouse') THEN num_nulls(host, port, database_name, username, ssl_mode) = 0
                AND num_nonnulls(project, service_account, max_query_bytes, auth_database, tls_mode, read_from, replica_set) = 0
            WHEN kind = 'bigquery' THEN num_nonnulls(host, port, database_name, username, ssl_mode, auth_database, tls_mode, read_from, replica_set) = 0
                AND num_nulls(project, service_account) = 0
            WHEN kind = 'mongodb' THEN num_nulls(host, database_name, username, auth_database, tls_mode, read_from) = 0
                AND num_nonnulls(port, ssl_mode, project, service_account, max_query_bytes) = 0
        END
    );

-- Collections, and time-series collections. A MongoDB view is a view.
ALTER TABLE source_tables DROP CONSTRAINT source_tables_kind_check;
ALTER TABLE source_tables ADD CONSTRAINT source_tables_kind_check
    CHECK (kind IN ('table', 'view', 'materialized_view', 'foreign_table', 'collection', 'time_series'));

-- The share of sampled documents that have a field, for a database whose
-- columns come from its documents. Null for the others.
ALTER TABLE source_columns ADD COLUMN seen real CHECK (seen BETWEEN 0 AND 1);

-- +goose Down
DELETE FROM connections WHERE kind = 'mongodb';
ALTER TABLE source_columns DROP COLUMN seen;
ALTER TABLE source_tables DROP CONSTRAINT source_tables_kind_check;
ALTER TABLE source_tables ADD CONSTRAINT source_tables_kind_check
    CHECK (kind IN ('table', 'view', 'materialized_view', 'foreign_table'));
ALTER TABLE connections
    DROP CONSTRAINT connections_details_check,
    ADD CONSTRAINT connections_details_check CHECK (
        CASE
            WHEN kind IN ('postgres', 'clickhouse') THEN num_nulls(host, port, database_name, username, ssl_mode) = 0
                AND num_nonnulls(project, service_account, max_query_bytes) = 0
            WHEN kind = 'bigquery' THEN num_nonnulls(host, port, database_name, username, ssl_mode) = 0
                AND num_nulls(project, service_account) = 0
        END
    ),
    DROP COLUMN auth_database,
    DROP COLUMN tls_mode,
    DROP COLUMN read_from,
    DROP COLUMN replica_set,
    DROP CONSTRAINT connections_kind_check,
    ADD CONSTRAINT connections_kind_check CHECK (kind IN ('postgres', 'bigquery', 'clickhouse'));
