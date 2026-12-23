-- +goose Up
-- A dashboard grant gives a user or a group a level on one dashboard, and so
-- on the charts it owns: 1 Viewer or 2 Editor. It adds to what the dashboard's
-- folder gives, and never takes away. It goes with the dashboard when the
-- dashboard moves. granted_by is who shared it.
CREATE TABLE dashboard_grants (
    dashboard_id uuid NOT NULL REFERENCES dashboards (id) ON DELETE CASCADE,
    user_id      uuid REFERENCES users (id) ON DELETE CASCADE,
    group_id     uuid REFERENCES groups (id) ON DELETE CASCADE,
    level        smallint NOT NULL CHECK (level BETWEEN 1 AND 2),
    granted_by   uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CHECK ((user_id IS NULL) <> (group_id IS NULL))
);

CREATE UNIQUE INDEX dashboard_grants_user_idx ON dashboard_grants (dashboard_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX dashboard_grants_group_idx ON dashboard_grants (dashboard_id, group_id) WHERE group_id IS NOT NULL;
CREATE INDEX dashboard_grants_user_id_idx ON dashboard_grants (user_id);
CREATE INDEX dashboard_grants_group_id_idx ON dashboard_grants (group_id);
CREATE INDEX dashboard_grants_granted_by_idx ON dashboard_grants (granted_by);

-- +goose Down
DROP TABLE dashboard_grants;
