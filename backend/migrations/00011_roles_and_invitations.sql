-- +goose Up
-- A role is the most a user can ever do. Deactivated users keep their content
-- but can't sign in.
ALTER TABLE users
    ADD COLUMN role text NOT NULL DEFAULT 'editor' CHECK (role IN ('admin', 'editor', 'viewer')),
    ADD COLUMN deactivated_at timestamptz;

-- So nothing changes for an existing install: its first user becomes the
-- Admin, and everyone else stays an Editor, which is what they could do.
UPDATE users SET role = 'admin'
WHERE id = (SELECT id FROM users ORDER BY created_at, id LIMIT 1);

ALTER TABLE users ALTER COLUMN role DROP DEFAULT;

CREATE INDEX users_role_idx ON users (role) WHERE deactivated_at IS NULL;

-- Glint is invitation only. An invitation names the PocketID user it's for, so
-- signing in matches on PocketID's ID rather than on an email that can change.
-- Only a hash of the link's token is stored.
CREATE TABLE invitations (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name                  text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    email                 text NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
    role                  text NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
    provider              text NOT NULL,
    subject               text NOT NULL,
    -- Glint made this PocketID user, rather than finding one that existed.
    subject_created       boolean NOT NULL,
    token_hash            bytea NOT NULL UNIQUE,
    expires_at            timestamptz NOT NULL,
    invited_by            uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at            timestamptz NOT NULL DEFAULT now(),
    used_at               timestamptz,
    used_by               uuid REFERENCES users (id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX invitations_open_email_idx ON invitations (lower(email)) WHERE used_at IS NULL;
CREATE INDEX invitations_open_subject_idx ON invitations (provider, subject) WHERE used_at IS NULL;

-- Glint's own settings, in a single row.
CREATE TABLE settings (
    id                boolean PRIMARY KEY DEFAULT true CHECK (id),
    top_level_folders text NOT NULL DEFAULT 'editors' CHECK (top_level_folders IN ('editors', 'admins'))
);

INSERT INTO settings DEFAULT VALUES;

-- +goose Down
DROP TABLE settings;
DROP TABLE invitations;
DROP INDEX users_role_idx;
ALTER TABLE users DROP COLUMN deactivated_at, DROP COLUMN role;
