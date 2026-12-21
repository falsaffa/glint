-- +goose Up
-- Each user has a private My Folder. Every folder inside it has the same owner,
-- so checking access is one comparison. Folders without an owner belong to the
-- organization.
CREATE TABLE folders (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    parent_id  uuid REFERENCES folders (id),
    owner_id   uuid REFERENCES users (id) ON DELETE CASCADE,
    my_folder  boolean NOT NULL DEFAULT false,
    created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    -- A My Folder is at the top, and is the only personal folder there.
    CHECK (NOT my_folder OR (owner_id IS NOT NULL AND parent_id IS NULL)),
    CHECK (my_folder OR parent_id IS NOT NULL OR owner_id IS NULL)
);

CREATE UNIQUE INDEX folders_my_folder_idx ON folders (owner_id) WHERE my_folder;
CREATE UNIQUE INDEX folders_sibling_name_idx ON folders (parent_id, lower(name)) WHERE parent_id IS NOT NULL;
CREATE UNIQUE INDEX folders_top_name_idx ON folders (lower(name)) WHERE parent_id IS NULL AND owner_id IS NULL;
CREATE INDEX folders_owner_id_idx ON folders (owner_id);

-- Users who signed in before folders existed.
INSERT INTO folders (name, owner_id, my_folder, created_by)
SELECT 'My Folder', id, true, id FROM users;

-- +goose Down
DROP TABLE folders;
