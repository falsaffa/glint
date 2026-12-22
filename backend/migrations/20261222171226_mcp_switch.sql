-- +goose Up
-- Whether AI apps can use Glint through its MCP server. Off until an admin
-- turns it on, since apps send what they read to an AI model.
ALTER TABLE settings ADD COLUMN mcp_enabled boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE settings DROP COLUMN mcp_enabled;
