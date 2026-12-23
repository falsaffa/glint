-- +goose Up
-- The room around a dashboard's text, inside its place.
ALTER TABLE dashboard_texts
    ADD COLUMN padding text NOT NULL DEFAULT 'none' CHECK (padding IN ('none', 'medium', 'extra_large'));

-- +goose Down
ALTER TABLE dashboard_texts DROP COLUMN padding;
