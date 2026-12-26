-- +goose Up
-- Openings and queries are saved a moment after they happen, so entries are
-- listed by time, and by ID only among those of the same time.
CREATE INDEX audit_events_time_idx ON audit_events (created_at, id);
CREATE INDEX audit_events_kind_time_idx ON audit_events (kind, created_at, id);
CREATE INDEX audit_events_actor_time_idx ON audit_events (actor_id, created_at, id);
DROP INDEX audit_events_created_idx, audit_events_kind_idx, audit_events_actor_idx;

-- +goose Down
CREATE INDEX audit_events_created_idx ON audit_events (created_at);
CREATE INDEX audit_events_kind_idx ON audit_events (kind, id);
CREATE INDEX audit_events_actor_idx ON audit_events (actor_id, id);
DROP INDEX audit_events_time_idx, audit_events_kind_time_idx, audit_events_actor_time_idx;
