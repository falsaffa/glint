-- +goose Up
-- Each approval of an AI app is a connection of its own, so that Claude Code
-- and Cursor, or one app on two computers, are listed and disconnected apart,
-- each with what it was allowed. A connection made before this may stand for
-- several.
ALTER TABLE app_grants DROP CONSTRAINT app_grants_user_id_client_id_key;
CREATE INDEX app_grants_user_id_idx ON app_grants (user_id);

-- +goose Down
DELETE FROM app_grants g USING app_grants newer
WHERE newer.user_id = g.user_id AND newer.client_id = g.client_id AND (newer.created_at, newer.id) > (g.created_at, g.id);
DROP INDEX app_grants_user_id_idx;
ALTER TABLE app_grants ADD CONSTRAINT app_grants_user_id_client_id_key UNIQUE (user_id, client_id);
