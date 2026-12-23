-- +goose Up
-- The charts and dashboards each user opened last, for search to list before
-- anything is typed. Only the latest are kept. Like a bookmark, one the user
-- can't see any more stays, hidden, in case they get access again.
CREATE TABLE recently_opened (
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    chart_id     uuid REFERENCES charts (id) ON DELETE CASCADE,
    dashboard_id uuid REFERENCES dashboards (id) ON DELETE CASCADE,
    opened_at    timestamptz NOT NULL,
    CHECK (num_nonnulls(chart_id, dashboard_id) = 1)
);
CREATE UNIQUE INDEX recently_opened_chart_idx ON recently_opened (user_id, chart_id) WHERE chart_id IS NOT NULL;
CREATE UNIQUE INDEX recently_opened_dashboard_idx ON recently_opened (user_id, dashboard_id) WHERE dashboard_id IS NOT NULL;
-- For finding the rows of something that's deleted.
CREATE INDEX recently_opened_chart_id_idx ON recently_opened (chart_id);
CREATE INDEX recently_opened_dashboard_id_idx ON recently_opened (dashboard_id);

-- +goose Down
DROP TABLE recently_opened;
