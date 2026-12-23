-- +goose Up
-- A connection can be to Postgres or BigQuery. Each kind has its own details,
-- and one secret: a password, or a service account key.
ALTER TABLE connections RENAME COLUMN password_encrypted TO secret_encrypted;
ALTER TABLE connections
    ADD COLUMN kind text NOT NULL DEFAULT 'postgres' CHECK (kind IN ('postgres', 'bigquery')),
    ADD COLUMN project text,
    ADD COLUMN service_account text,
    -- The most data a query may read, in bytes. Null means no limit.
    ADD COLUMN max_query_bytes bigint CHECK (max_query_bytes > 0),
    ALTER COLUMN host DROP NOT NULL,
    ALTER COLUMN port DROP NOT NULL,
    ALTER COLUMN database_name DROP NOT NULL,
    ALTER COLUMN username DROP NOT NULL,
    ALTER COLUMN ssl_mode DROP NOT NULL,
    ADD CONSTRAINT connections_details_check CHECK (
        CASE kind
            WHEN 'postgres' THEN num_nulls(host, port, database_name, username, ssl_mode) = 0
                AND num_nonnulls(project, service_account, max_query_bytes) = 0
            WHEN 'bigquery' THEN num_nonnulls(host, port, database_name, username, ssl_mode) = 0
                AND num_nulls(project, service_account) = 0
        END
    );

-- +goose Down
DELETE FROM connections WHERE kind = 'bigquery';
ALTER TABLE connections
    DROP CONSTRAINT connections_details_check,
    DROP COLUMN kind,
    DROP COLUMN project,
    DROP COLUMN service_account,
    DROP COLUMN max_query_bytes,
    ALTER COLUMN host SET NOT NULL,
    ALTER COLUMN port SET NOT NULL,
    ALTER COLUMN database_name SET NOT NULL,
    ALTER COLUMN username SET NOT NULL,
    ALTER COLUMN ssl_mode SET NOT NULL;
ALTER TABLE connections RENAME COLUMN secret_encrypted TO password_encrypted;
