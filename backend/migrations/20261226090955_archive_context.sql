-- +goose Up
-- Removing an entry keeps it and its history, out of use, so that it can be
-- restored. See docs/specs/20261226085759-review-context-in-ai-apps.md.
ALTER TABLE context_entries
    -- Null while it's in use.
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN archived_by uuid REFERENCES users (id) ON DELETE SET NULL;

-- An entry that's archived or restored says the same as before, in a version of
-- its own.
ALTER TABLE context_versions
    ADD COLUMN event text NOT NULL DEFAULT 'saved' CHECK (event IN ('saved', 'archived', 'restored'));

-- +goose Down
DELETE FROM context_entries WHERE archived_at IS NOT NULL;
ALTER TABLE context_versions DROP COLUMN event;
ALTER TABLE context_entries DROP COLUMN archived_by, DROP COLUMN archived_at;
