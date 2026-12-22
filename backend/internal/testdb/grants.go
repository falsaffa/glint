package testdb

import (
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Levels for Share, as folder_grants stores them.
const (
	Viewer = 1
	Editor = 2
	Admin  = 3
)

// ShareWithEveryone grants the Everyone group a level on a folder, as an
// organization folder had before folders had permissions.
func ShareWithEveryone(t *testing.T, pool *pgxpool.Pool, folderID string, level int) {
	t.Helper()
	_, err := pool.Exec(t.Context(), `
		INSERT INTO folder_grants (folder_id, group_id, level)
		SELECT $1, id, $2 FROM groups WHERE everyone
		ON CONFLICT (folder_id, group_id) WHERE group_id IS NOT NULL DO UPDATE SET level = excluded.level`, folderID, level)
	if err != nil {
		t.Fatal(err)
	}
}
