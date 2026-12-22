-- +goose Up
-- What each user bookmarked, in their own order. A bookmark goes when its item
-- does. One whose item the user can't see any more stays, hidden, in case they
-- get access again.
CREATE TABLE bookmarks (
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    chart_id     uuid REFERENCES charts (id) ON DELETE CASCADE,
    dashboard_id uuid REFERENCES dashboards (id) ON DELETE CASCADE,
    folder_id    uuid REFERENCES folders (id) ON DELETE CASCADE,
    position     integer NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CHECK (num_nonnulls(chart_id, dashboard_id, folder_id) = 1)
);

CREATE UNIQUE INDEX bookmarks_chart_idx ON bookmarks (user_id, chart_id) WHERE chart_id IS NOT NULL;
CREATE UNIQUE INDEX bookmarks_dashboard_idx ON bookmarks (user_id, dashboard_id) WHERE dashboard_id IS NOT NULL;
CREATE UNIQUE INDEX bookmarks_folder_idx ON bookmarks (user_id, folder_id) WHERE folder_id IS NOT NULL;
-- For finding bookmarks of something that's deleted.
CREATE INDEX bookmarks_chart_id_idx ON bookmarks (chart_id);
CREATE INDEX bookmarks_dashboard_id_idx ON bookmarks (dashboard_id);
CREATE INDEX bookmarks_folder_id_idx ON bookmarks (folder_id);

-- +goose Down
DROP TABLE bookmarks;
