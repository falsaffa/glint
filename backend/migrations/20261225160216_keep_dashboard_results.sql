-- +goose Up
-- For how many minutes dashboards' results are kept, up to a day. 0 is not at
-- all. The results themselves are only in memory, never in this database.
ALTER TABLE settings ADD COLUMN dashboard_cache_minutes integer NOT NULL DEFAULT 15
    CHECK (dashboard_cache_minutes BETWEEN 0 AND 1440);
-- Null follows the setting above.
ALTER TABLE dashboards ADD COLUMN cache_minutes integer CHECK (cache_minutes BETWEEN 0 AND 1440);
-- When the database was asked, for a query answered with a kept result.
ALTER TABLE audit_queries ADD COLUMN kept_from timestamptz;

-- +goose Down
ALTER TABLE audit_queries DROP COLUMN kept_from;
ALTER TABLE dashboards DROP COLUMN cache_minutes;
ALTER TABLE settings DROP COLUMN dashboard_cache_minutes;
