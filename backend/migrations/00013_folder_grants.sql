-- +goose Up
-- A grant gives a user or a group a level on a folder: 1 Viewer, 2 Editor,
-- 3 Admin. It passes down to the folders inside. The owner of a My Folder is
-- its Admin without a grant, through folders.owner_id.
CREATE TABLE folder_grants (
    folder_id  uuid NOT NULL REFERENCES folders (id) ON DELETE CASCADE,
    user_id    uuid REFERENCES users (id) ON DELETE CASCADE,
    group_id   uuid REFERENCES groups (id) ON DELETE CASCADE,
    level      smallint NOT NULL CHECK (level BETWEEN 1 AND 3),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((user_id IS NULL) <> (group_id IS NULL))
);

CREATE UNIQUE INDEX folder_grants_user_idx ON folder_grants (folder_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX folder_grants_group_idx ON folder_grants (folder_id, group_id) WHERE group_id IS NOT NULL;
CREATE INDEX folder_grants_user_id_idx ON folder_grants (user_id);
CREATE INDEX folder_grants_group_id_idx ON folder_grants (group_id);

-- Everyone could edit every organization folder before, so they still can.
INSERT INTO folder_grants (folder_id, group_id, level)
SELECT folders.id, groups.id, 2
FROM folders, groups
WHERE folders.parent_id IS NULL AND folders.owner_id IS NULL AND groups.everyone;

-- Whoever creates a folder is its Admin from now on, so the same goes for
-- those already made: their creators can still rename and move them.
INSERT INTO folder_grants (folder_id, user_id, level)
SELECT id, created_by, 3
FROM folders
WHERE owner_id IS NULL AND created_by IS NOT NULL;

-- +goose Down
DROP TABLE folder_grants;
