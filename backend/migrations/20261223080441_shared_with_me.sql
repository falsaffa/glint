-- +goose Up
-- granted_by is who shared a folder, for Shared with me. Grants made before it
-- have none, except the Admin grant each folder's creator gets, which is their
-- own and so isn't "shared with" them.
ALTER TABLE folder_grants ADD COLUMN granted_by uuid REFERENCES users (id) ON DELETE SET NULL;

UPDATE folder_grants g SET granted_by = g.user_id
FROM folders f
WHERE f.id = g.folder_id AND g.user_id = f.created_by AND g.level = 3;

CREATE INDEX folder_grants_granted_by_idx ON folder_grants (granted_by);

-- +goose Down
ALTER TABLE folder_grants DROP COLUMN granted_by;
