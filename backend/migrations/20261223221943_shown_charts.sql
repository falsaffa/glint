-- +goose Up
-- New charts that AI apps showed someone, so that a link can open them in
-- Glint. They hold how to draw a chart, and never its rows. Each is only for
-- that person, and is deleted after 30 days.
CREATE TABLE shown_charts (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name          text NOT NULL,
    connection_id uuid NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
    sql           text NOT NULL,
    config        jsonb NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX shown_charts_created_idx ON shown_charts (created_at);

-- +goose Down
DROP TABLE shown_charts;
