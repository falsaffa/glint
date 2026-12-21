-- +goose Up
-- A saved chart: where it lives, which database it reads, its SQL, and its
-- chart config. Query results are never stored.
CREATE TABLE charts (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Refuses to delete a folder that still has charts.
    folder_id     uuid NOT NULL REFERENCES folders (id),
    name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    description   text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
    -- A chart outlives its connection, and asks for another.
    connection_id uuid REFERENCES connections (id) ON DELETE SET NULL,
    sql           text NOT NULL,
    config        jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
    version       bigint NOT NULL DEFAULT 1,
    created_by    uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_by    uuid REFERENCES users (id) ON DELETE SET NULL,
    updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX charts_folder_id_idx ON charts (folder_id);
CREATE INDEX charts_connection_id_idx ON charts (connection_id);

-- +goose Down
DROP TABLE charts;
