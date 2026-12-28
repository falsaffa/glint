-- +goose Up
-- A connection can also be to ClickHouse, which has the same details as Postgres.
ALTER TABLE connections
    DROP CONSTRAINT connections_kind_check,
    DROP CONSTRAINT connections_details_check,
    DROP CONSTRAINT connections_max_queries_kind_check,
    ADD CONSTRAINT connections_kind_check CHECK (kind IN ('postgres', 'bigquery', 'clickhouse')),
    ADD CONSTRAINT connections_details_check CHECK (
        CASE
            WHEN kind IN ('postgres', 'clickhouse') THEN num_nulls(host, port, database_name, username, ssl_mode) = 0
                AND num_nonnulls(project, service_account, max_query_bytes) = 0
            WHEN kind = 'bigquery' THEN num_nonnulls(host, port, database_name, username, ssl_mode) = 0
                AND num_nulls(project, service_account) = 0
        END
    ),
    ADD CONSTRAINT connections_max_queries_kind_check CHECK ((kind <> 'bigquery') = (max_queries IS NOT NULL));

-- How a ClickHouse table stores its rows, such as ReplacingMergeTree. Empty for
-- other databases.
ALTER TABLE source_tables ADD COLUMN engine text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE source_tables DROP COLUMN engine;
DELETE FROM connections WHERE kind = 'clickhouse';
ALTER TABLE connections
    DROP CONSTRAINT connections_kind_check,
    DROP CONSTRAINT connections_details_check,
    DROP CONSTRAINT connections_max_queries_kind_check,
    ADD CONSTRAINT connections_kind_check CHECK (kind IN ('postgres', 'bigquery')),
    ADD CONSTRAINT connections_details_check CHECK (
        CASE kind
            WHEN 'postgres' THEN num_nulls(host, port, database_name, username, ssl_mode) = 0
                AND num_nonnulls(project, service_account, max_query_bytes) = 0
            WHEN 'bigquery' THEN num_nonnulls(host, port, database_name, username, ssl_mode) = 0
                AND num_nulls(project, service_account) = 0
        END
    ),
    ADD CONSTRAINT connections_max_queries_kind_check CHECK ((kind = 'postgres') = (max_queries IS NOT NULL));
