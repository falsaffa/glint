-- +goose Up
-- A chart's filters: names for time conditions in its SQL, whose period can be
-- changed without changing the chart. An array of {id, name, targets}. Periods
-- chosen for them aren't stored here.
ALTER TABLE charts ADD COLUMN filters jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(filters) = 'array');

-- +goose Down
ALTER TABLE charts DROP COLUMN filters;
