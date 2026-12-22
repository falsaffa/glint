-- +goose Up
-- The organization's own chart colors, for charts that don't set theirs. Null
-- for light means Glint's colors, and null for dark means Glint adjusts the
-- light ones. An empty color within either is Glint's.
ALTER TABLE settings
	ADD COLUMN chart_colors_light jsonb,
	ADD COLUMN chart_colors_dark jsonb;

-- +goose Down
ALTER TABLE settings
	DROP COLUMN chart_colors_light,
	DROP COLUMN chart_colors_dark;
