-- +goose Up
-- Context and the audit log each added kinds of their own, on branches that
-- some databases got in the other order, which left one's out.
ALTER TABLE notifications DROP CONSTRAINT notifications_target_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_target_kind_check
    CHECK (target_kind IN ('user', 'group', 'chart', 'dashboard', 'folder', 'context', 'suggestion', 'audit_log'));

-- +goose Down
-- It was the same before, but for those databases.
SELECT 1;
