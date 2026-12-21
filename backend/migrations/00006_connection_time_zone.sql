-- +goose Up
-- The time zone a database's data is in, which says when "today" and "this
-- month" start for its filters. An IANA name, such as America/New_York.
ALTER TABLE connections ADD COLUMN time_zone text NOT NULL DEFAULT 'UTC'
    CHECK (time_zone <> '' AND length(time_zone) <= 64);

-- +goose Down
ALTER TABLE connections DROP COLUMN time_zone;
