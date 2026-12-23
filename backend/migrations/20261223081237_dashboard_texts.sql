-- +goose Up
-- Text on a dashboard: Markdown, as written, with its place on the grid beside
-- the charts. It can be shorter than a chart, to hold one heading.
CREATE TABLE dashboard_texts (
    id           uuid PRIMARY KEY,
    dashboard_id uuid NOT NULL REFERENCES dashboards (id) ON DELETE CASCADE,
    markdown     text NOT NULL CHECK (length(markdown) BETWEEN 1 AND 10000),
    grid_column  integer NOT NULL CHECK (grid_column BETWEEN 0 AND 31),
    grid_row     integer NOT NULL CHECK (grid_row BETWEEN 0 AND 20000),
    width        integer NOT NULL CHECK (width BETWEEN 4 AND 32),
    height       integer NOT NULL CHECK (height BETWEEN 2 AND 48),
    CHECK (grid_column + width <= 32)
);
CREATE INDEX dashboard_texts_dashboard_id_idx ON dashboard_texts (dashboard_id);

-- +goose Down
DROP TABLE dashboard_texts;
