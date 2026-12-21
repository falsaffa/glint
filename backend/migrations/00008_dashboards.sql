-- +goose Up
-- A dashboard: charts of its own, placed on a 16-column grid. Query results
-- are never stored.
CREATE TABLE dashboards (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Refuses to delete a folder that still has dashboards.
    folder_id   uuid NOT NULL REFERENCES folders (id),
    name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
    version     bigint NOT NULL DEFAULT 1,
    created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX dashboards_folder_id_idx ON dashboards (folder_id);

-- A chart that belongs to one dashboard. It's a copy, never a link to a saved chart.
CREATE TABLE dashboard_charts (
    id            uuid PRIMARY KEY,
    dashboard_id  uuid NOT NULL REFERENCES dashboards (id) ON DELETE CASCADE,
    -- Its order in the dashboard, for reading and stacking on narrow screens.
    position      integer NOT NULL CHECK (position >= 0),
    title         text NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
    description   text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
    -- A chart outlives its connection, and asks for another.
    connection_id uuid REFERENCES connections (id) ON DELETE SET NULL,
    sql           text NOT NULL,
    config        jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
    -- Its place on the grid, in grid boxes.
    grid_column   integer NOT NULL CHECK (grid_column BETWEEN 0 AND 15),
    grid_row      integer NOT NULL CHECK (grid_row BETWEEN 0 AND 10000),
    width         integer NOT NULL CHECK (width BETWEEN 2 AND 16),
    height        integer NOT NULL CHECK (height BETWEEN 2 AND 24),
    CHECK (grid_column + width <= 16),
    UNIQUE (dashboard_id, position)
);

CREATE INDEX dashboard_charts_connection_id_idx ON dashboard_charts (connection_id);

-- +goose Down
DROP TABLE dashboard_charts;
DROP TABLE dashboards;
