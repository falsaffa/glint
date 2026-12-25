-- +goose Up
-- What people, and the AI apps they use, think the organization's context
-- should say. An admin decides, on the website. See
-- docs/specs/20261224090028-context.md.
CREATE TABLE context_suggestions (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- The entry to change or remove, whose suggestions go when it does. Null for
    -- a new one, until it's approved.
    entry_id     uuid REFERENCES context_entries (id) ON DELETE CASCADE,
    kind         text NOT NULL CHECK (kind IN ('add', 'change', 'remove')),
    -- The version it was made from. Null for a new entry.
    version      bigint,
    -- All that the entry would say, as context_versions has it. Null for a
    -- removal.
    content      jsonb CHECK ((content IS NULL) = (kind = 'remove')),
    reason       text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
    -- The AI app it came through, by the name it gave itself. Empty for the
    -- website.
    app          text NOT NULL DEFAULT '',
    suggested_by uuid REFERENCES users (id) ON DELETE SET NULL,
    suggested_at timestamptz NOT NULL DEFAULT now(),
    status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'declined', 'withdrawn')),
    -- Why it was declined.
    answer       text NOT NULL DEFAULT '' CHECK (length(answer) <= 1000),
    decided_by   uuid REFERENCES users (id) ON DELETE SET NULL,
    decided_at   timestamptz,
    CHECK (kind = 'add' OR entry_id IS NOT NULL)
);

CREATE INDEX context_suggestions_open_idx ON context_suggestions (suggested_at) WHERE status = 'open';
CREATE INDEX context_suggestions_entry_id_idx ON context_suggestions (entry_id);
CREATE INDEX context_suggestions_suggested_by_idx ON context_suggestions (suggested_by, suggested_at);

-- An approved version is saved by the admin, and was someone else's idea.
ALTER TABLE context_versions
    ADD COLUMN suggested_by uuid REFERENCES users (id) ON DELETE SET NULL,
    ADD COLUMN app text NOT NULL DEFAULT '';

ALTER TABLE notifications DROP CONSTRAINT notifications_target_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_target_kind_check
    CHECK (target_kind IN ('user', 'group', 'chart', 'dashboard', 'folder', 'context', 'suggestion'));

-- +goose Down
DELETE FROM notifications WHERE target_kind IN ('context', 'suggestion');
ALTER TABLE notifications DROP CONSTRAINT notifications_target_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_target_kind_check
    CHECK (target_kind IN ('user', 'group', 'chart', 'dashboard', 'folder'));
ALTER TABLE context_versions DROP COLUMN app, DROP COLUMN suggested_by;
DROP TABLE context_suggestions;
