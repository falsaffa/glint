-- +goose Up
-- A chart grant gives a user or a group a level on one chart: 1 Viewer or
-- 2 Editor. It adds to what the chart's folder gives, and never takes away.
-- It goes with the chart when the chart moves. granted_by is who shared it.
CREATE TABLE chart_grants (
    chart_id   uuid NOT NULL REFERENCES charts (id) ON DELETE CASCADE,
    user_id    uuid REFERENCES users (id) ON DELETE CASCADE,
    group_id   uuid REFERENCES groups (id) ON DELETE CASCADE,
    level      smallint NOT NULL CHECK (level BETWEEN 1 AND 2),
    granted_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((user_id IS NULL) <> (group_id IS NULL))
);

CREATE UNIQUE INDEX chart_grants_user_idx ON chart_grants (chart_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX chart_grants_group_idx ON chart_grants (chart_id, group_id) WHERE group_id IS NOT NULL;
CREATE INDEX chart_grants_user_id_idx ON chart_grants (user_id);
CREATE INDEX chart_grants_group_id_idx ON chart_grants (group_id);
CREATE INDEX chart_grants_granted_by_idx ON chart_grants (granted_by);

-- +goose Down
DROP TABLE chart_grants;
