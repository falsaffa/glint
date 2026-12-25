package charts

import (
	"context"

	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/folders"
)

func (c Chart) target() audit.Target {
	return audit.Target{Kind: audit.Chart, ID: c.ID, Name: c.Name}
}

// recordChange records what changed about a chart.
func recordChange(ctx context.Context, tx pgx.Tx, before, after Chart) error {
	change := folders.ContentChange{Name: before.Name, FolderID: before.FolderID, NewFolderID: after.FolderID}
	if before.ConnectionID != after.ConnectionID {
		from, err := connectionName(ctx, tx, before.ConnectionID)
		if err != nil {
			return err
		}
		to, err := connectionName(ctx, tx, after.ConnectionID)
		if err != nil {
			return err
		}
		change.Changes = append(change.Changes, audit.Change{What: "Connection", Before: from, After: to})
	}
	for _, part := range []struct {
		name    string
		changed bool
	}{
		{"SQL", before.SQL != after.SQL},
		{"how it's drawn", before.Config != after.Config},
		{"filters", filtersJSON(before.Filters) != filtersJSON(after.Filters)},
		{"description", before.Description != after.Description},
	} {
		if part.changed {
			change.Parts = append(change.Parts, part.name)
		}
	}
	return folders.RecordChange(ctx, tx, after.target(), change)
}

// connectionName is a connection's name, or empty for none.
func connectionName(ctx context.Context, q folders.Querier, id string) (name string, err error) {
	err = q.QueryRow(ctx, `SELECT coalesce((SELECT name FROM connections WHERE id = nullif($1, '')::uuid), '')`, id).Scan(&name)
	return name, err
}

// recordRefused records SQL that someone may not run on a connection.
func (s *Store) recordRefused(ctx context.Context, connectionID, sql string) error {
	name, err := connectionName(ctx, s.pool, connectionID)
	if err != nil {
		return err
	}
	return audit.RefuseQuery(ctx, s.pool, audit.Query{
		Action:     glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN,
		Connection: audit.Target{Kind: audit.Connection, ID: connectionID, Name: name}, SQL: sql,
	})
}
