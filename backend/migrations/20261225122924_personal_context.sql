-- +goose Up
-- Entries of one person's own, beside the organization's. AI apps save them as
-- the person talks. See docs/specs/20261224090028-context.md.
ALTER TABLE context_entries
    -- Whose it is. Null for the organization's.
    ADD COLUMN owner_id uuid REFERENCES users (id) ON DELETE CASCADE,
    -- Inferred if an AI app worked it out and nobody has confirmed it.
    ADD COLUMN status text NOT NULL DEFAULT 'approved' CHECK (status IN ('inferred', 'confirmed', 'approved')),
    ADD CONSTRAINT context_entries_owner_status_check CHECK ((owner_id IS NULL) = (status = 'approved'));

CREATE INDEX context_entries_owner_id_idx ON context_entries (owner_id);

-- The person's own entry that a suggestion is from, which goes once it's approved.
ALTER TABLE context_suggestions
    ADD COLUMN from_entry_id uuid REFERENCES context_entries (id) ON DELETE SET NULL;

CREATE INDEX context_suggestions_from_entry_id_idx ON context_suggestions (from_entry_id);

-- +goose Down
ALTER TABLE context_suggestions DROP COLUMN from_entry_id;
DELETE FROM context_entries WHERE owner_id IS NOT NULL;
ALTER TABLE context_entries DROP COLUMN status, DROP COLUMN owner_id;
