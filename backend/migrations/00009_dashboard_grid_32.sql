-- The dashboard grid goes from 16 columns to 32, with rows half as tall, so
-- charts can be placed more finely. Every place doubles, so each chart keeps
-- its shape and its place on the page.

-- +goose Up
ALTER TABLE dashboard_charts
    DROP CONSTRAINT dashboard_charts_grid_column_check,
    DROP CONSTRAINT dashboard_charts_grid_row_check,
    DROP CONSTRAINT dashboard_charts_width_check,
    DROP CONSTRAINT dashboard_charts_height_check,
    DROP CONSTRAINT dashboard_charts_check;

UPDATE dashboard_charts
SET grid_column = grid_column * 2, grid_row = grid_row * 2, width = width * 2, height = height * 2;

ALTER TABLE dashboard_charts
    ADD CONSTRAINT dashboard_charts_grid_column_check CHECK (grid_column BETWEEN 0 AND 31),
    ADD CONSTRAINT dashboard_charts_grid_row_check CHECK (grid_row BETWEEN 0 AND 20000),
    ADD CONSTRAINT dashboard_charts_width_check CHECK (width BETWEEN 4 AND 32),
    ADD CONSTRAINT dashboard_charts_height_check CHECK (height BETWEEN 4 AND 48),
    ADD CONSTRAINT dashboard_charts_check CHECK (grid_column + width <= 32);

-- +goose Down
ALTER TABLE dashboard_charts
    DROP CONSTRAINT dashboard_charts_grid_column_check,
    DROP CONSTRAINT dashboard_charts_grid_row_check,
    DROP CONSTRAINT dashboard_charts_width_check,
    DROP CONSTRAINT dashboard_charts_height_check,
    DROP CONSTRAINT dashboard_charts_check;

-- Odd places round down, and widths shrink to fit, so some charts may overlap until moved.
UPDATE dashboard_charts
SET grid_column = grid_column / 2, grid_row = grid_row / 2,
    width = LEAST(16 - grid_column / 2, GREATEST(2, width / 2)), height = GREATEST(2, height / 2);

ALTER TABLE dashboard_charts
    ADD CONSTRAINT dashboard_charts_grid_column_check CHECK (grid_column BETWEEN 0 AND 15),
    ADD CONSTRAINT dashboard_charts_grid_row_check CHECK (grid_row BETWEEN 0 AND 10000),
    ADD CONSTRAINT dashboard_charts_width_check CHECK (width BETWEEN 2 AND 16),
    ADD CONSTRAINT dashboard_charts_height_check CHECK (height BETWEEN 2 AND 24),
    ADD CONSTRAINT dashboard_charts_check CHECK (grid_column + width <= 16);
