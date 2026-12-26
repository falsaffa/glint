-- +goose Up
-- Which AI app an admin decided through, which is empty for the website. See
-- docs/specs/20261226085759-review-context-in-ai-apps.md.
ALTER TABLE context_suggestions ADD COLUMN decided_app text NOT NULL DEFAULT '';
ALTER TABLE context_versions ADD COLUMN approved_app text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE context_versions DROP COLUMN approved_app;
ALTER TABLE context_suggestions DROP COLUMN decided_app;
