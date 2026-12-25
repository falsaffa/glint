package access

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/auth"
)

// SharedLimit is the most Shared with me lists.
const SharedLimit = 200

// Shared is something shared with a user, for Shared with me.
type Shared struct {
	// Kind is "chart", "dashboard", "document", or "folder".
	Kind      string
	ID        string
	Name      string
	ChartType string
	// MyFolder and OwnerName are set for someone's My Folder.
	MyFolder  bool
	OwnerName string
	// By is the name of whoever shared it, or empty if that isn't known.
	By string
	At time.Time
}

// SharedWith lists what's shared with the user, or with a group they're in,
// newest first. Grants to Everyone aren't included, or every organization
// folder would be "shared with" everyone, and nor are grants a user made
// themselves, such as the Admin grant on a folder they created. Something
// shared more than once is listed once, at its newest share. A grant always
// lets the user see what it's on, so everything listed can be opened.
func SharedWith(ctx context.Context, q Querier, user auth.User) ([]Shared, error) {
	rows, err := q.Query(ctx, `
		WITH mine AS (SELECT group_id FROM group_members WHERE user_id = $1),
		granted AS (
			SELECT 'folder' AS kind, folder_id AS id, created_at, granted_by, user_id, group_id FROM folder_grants
			UNION ALL
			SELECT 'chart', chart_id, created_at, granted_by, user_id, group_id FROM chart_grants
			UNION ALL
			SELECT 'dashboard', dashboard_id, created_at, granted_by, user_id, group_id FROM dashboard_grants
			UNION ALL
			SELECT 'document', document_id, created_at, granted_by, user_id, group_id FROM document_grants
		),
		newest AS (
			SELECT DISTINCT ON (kind, id) kind, id, created_at, granted_by
			FROM granted
			WHERE (user_id = $1 OR group_id IN (SELECT group_id FROM mine)) AND granted_by IS DISTINCT FROM $1
			ORDER BY kind, id, created_at DESC
		)
		SELECT n.kind, n.id::text, coalesce(c.name, d.name, doc.name, f.name, ''), coalesce(c.config->>'type', ''),
			coalesce(f.my_folder, false), coalesce(owner.name, ''), coalesce(by.name, ''), n.created_at
		FROM newest n
		LEFT JOIN charts c ON n.kind = 'chart' AND c.id = n.id
		LEFT JOIN dashboards d ON n.kind = 'dashboard' AND d.id = n.id
		LEFT JOIN documents doc ON n.kind = 'document' AND doc.id = n.id
		LEFT JOIN folders f ON n.kind = 'folder' AND f.id = n.id
		LEFT JOIN users owner ON owner.id = f.owner_id
		LEFT JOIN users by ON by.id = n.granted_by
		ORDER BY n.created_at DESC, n.id
		LIMIT $2`, user.ID, SharedLimit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Shared, error) {
		var s Shared
		err := row.Scan(&s.Kind, &s.ID, &s.Name, &s.ChartType, &s.MyFolder, &s.OwnerName, &s.By, &s.At)
		return s, err
	})
}
