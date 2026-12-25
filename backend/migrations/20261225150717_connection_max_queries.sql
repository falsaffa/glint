-- +goose Up
-- The most queries Glint runs at once on a connection's database. Null for
-- BigQuery, which lines up queries itself.
ALTER TABLE connections ADD COLUMN max_queries integer DEFAULT 8 CHECK (max_queries BETWEEN 1 AND 100);
UPDATE connections SET max_queries = NULL WHERE kind = 'bigquery';
ALTER TABLE connections ADD CONSTRAINT connections_max_queries_kind_check
    CHECK ((kind = 'postgres') = (max_queries IS NOT NULL));

-- +goose Down
ALTER TABLE connections DROP COLUMN max_queries;
