-- +goose Up
-- A dashboard chart's own filters, as a saved chart has: an array of
-- {id, name, kind, targets}.
ALTER TABLE dashboard_charts ADD COLUMN filters jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(filters) = 'array');

-- A dashboard's filters, each linked to some of its charts' filters: an array
-- of {id, name, kind, links, starts_as}. A starting value is one someone
-- chose, never data from a customer's database.
ALTER TABLE dashboards ADD COLUMN filters jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(filters) = 'array');

-- +goose Down
ALTER TABLE dashboards DROP COLUMN filters;
ALTER TABLE dashboard_charts DROP COLUMN filters;
