// Package migrations embeds the goose SQL migrations for the Glint database.
package migrations

import "embed"

//go:embed *.sql
var FS embed.FS
