-- +goose Up
-- How long each period on a metric's chart is, found from its rows when it's
-- saved. The answer for one month is a single row, which doesn't say. Empty if
-- the chart isn't by date.
ALTER TABLE context_charts ADD COLUMN period text NOT NULL DEFAULT ''
    CHECK (period IN ('', 'hour', 'day', 'week', 'month', 'quarter', 'year'));

-- +goose Down
ALTER TABLE context_charts DROP COLUMN period;
