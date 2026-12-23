-- +goose Up
-- What each user was told about, newest last. Each has its own row for each
-- person told, since each reads it in their own time. None are deleted, so
-- people can look back. The text is as it was when it happened.
CREATE TABLE notifications (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    -- Only for admins to know, so it's hidden while the user isn't one.
    for_admins  boolean NOT NULL,
    title       text NOT NULL CHECK (title <> ''),
    detail      text NOT NULL DEFAULT '',
    -- What clicking it opens. Without an ID, it's the page that lists them,
    -- such as for a group that was deleted.
    target_kind text NOT NULL CHECK (target_kind IN ('user', 'group', 'chart', 'dashboard', 'folder')),
    target_id   uuid,
    created_at  timestamptz NOT NULL DEFAULT now(),
    read_at     timestamptz
);

CREATE INDEX notifications_user_idx ON notifications (user_id, id);
CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;

-- +goose Down
DROP TABLE notifications;
