-- +goose Up
-- Can query: who may choose a connection, read its schema, and write and run
-- SQL on it. Admins can query every connection without a grant. Saved charts
-- and dashboards run without it.
CREATE TABLE connection_grants (
    connection_id uuid NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
    user_id       uuid REFERENCES users (id) ON DELETE CASCADE,
    group_id      uuid REFERENCES groups (id) ON DELETE CASCADE,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CHECK ((user_id IS NULL) <> (group_id IS NULL))
);

CREATE UNIQUE INDEX connection_grants_user_idx ON connection_grants (connection_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX connection_grants_group_idx ON connection_grants (connection_id, group_id) WHERE group_id IS NOT NULL;
CREATE INDEX connection_grants_user_id_idx ON connection_grants (user_id);
CREATE INDEX connection_grants_group_id_idx ON connection_grants (group_id);

-- Everyone could query every connection before, so they still can.
INSERT INTO connection_grants (connection_id, group_id)
SELECT connections.id, groups.id FROM connections, groups WHERE groups.everyone;

-- +goose Down
DROP TABLE connection_grants;
