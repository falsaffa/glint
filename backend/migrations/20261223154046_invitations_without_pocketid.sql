-- +goose Up

-- An invitation's link is all it takes to join, with a passkey or with the
-- identity provider, so an invitation no longer names who it's for there.
DROP INDEX invitations_open_subject_idx;
ALTER TABLE invitations DROP COLUMN provider, DROP COLUMN subject, DROP COLUMN subject_created;

-- Joining with a passkey is a passkey ceremony of its own.
ALTER TABLE passkey_challenges DROP CONSTRAINT passkey_challenges_purpose_check;
ALTER TABLE passkey_challenges ADD CONSTRAINT passkey_challenges_purpose_check
    CHECK (purpose IN ('sign_in', 'setup', 'link', 'add', 'invite'));

-- +goose Down
DELETE FROM passkey_challenges WHERE purpose = 'invite';
ALTER TABLE passkey_challenges DROP CONSTRAINT passkey_challenges_purpose_check;
ALTER TABLE passkey_challenges ADD CONSTRAINT passkey_challenges_purpose_check
    CHECK (purpose IN ('sign_in', 'setup', 'link', 'add'));

-- Invitations made since can't say who they were for at PocketID.
ALTER TABLE invitations
    ADD COLUMN provider text NOT NULL DEFAULT 'pocketid',
    ADD COLUMN subject text NOT NULL DEFAULT '',
    ADD COLUMN subject_created boolean NOT NULL DEFAULT false;
CREATE INDEX invitations_open_subject_idx ON invitations (provider, subject) WHERE used_at IS NULL;
