package folders

import (
	"context"

	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
)

// label is how the audit log names a folder. Everyone has a My Folder, so it
// says whose.
func (f Folder) label() string {
	if f.MyFolder && f.OwnerName != "" {
		return f.OwnerName + "'s Folder"
	}
	return f.Name
}

// Target is the folder, for the audit log.
func (f Folder) Target() audit.Target {
	return audit.Target{Kind: audit.Folder, ID: f.ID, Name: f.label()}
}

// Label is how the audit log names a folder by its ID. Empty is the top level.
func Label(ctx context.Context, q Querier, id string) (string, error) {
	if id == "" {
		return "Top level", nil
	}
	f, err := scan(q.QueryRow(ctx, `SELECT `+columns+` FROM folders WHERE id = $1`, id))
	return f.label(), err
}

// Record adds an entry about something in a folder, which it names.
func Record(ctx context.Context, tx pgx.Tx, action audit.Action, target audit.Target, folderID string) error {
	where, err := Label(ctx, tx, folderID)
	if err != nil {
		return err
	}
	return audit.Record(ctx, tx, audit.Event{Action: action, Target: target, Detail: "In " + where})
}

// ContentChange is what changed about a chart or a dashboard.
type ContentChange struct {
	// Name and FolderID are from before.
	Name     string
	FolderID string
	// NewFolderID is where it is now.
	NewFolderID string
	// Parts names the parts that changed, such as "SQL". What they held isn't kept.
	Parts []string
	// Changes are others, with what they were.
	Changes []audit.Change
}

// RecordChange adds an entry for a change to a chart or a dashboard, named as
// it is now. If nothing changed, it adds none.
func RecordChange(ctx context.Context, tx pgx.Tx, target audit.Target, c ContentChange) error {
	changes := audit.Changed(audit.Change{What: "Name", Before: c.Name, After: target.Name})
	renamed := len(changes) > 0
	moved := c.FolderID != c.NewFolderID
	if moved {
		from, err := Label(ctx, tx, c.FolderID)
		if err != nil {
			return err
		}
		to, err := Label(ctx, tx, c.NewFolderID)
		if err != nil {
			return err
		}
		changes = append(changes, audit.Change{What: "Folder", Before: from, After: to})
	}
	changes = append(changes, c.Changes...)
	e := audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_CONTENT_CHANGED, Target: target, Changes: changes}
	switch {
	case len(changes) == 0 && len(c.Parts) == 0:
		return nil
	case len(c.Parts) > 0:
		e.Detail = "Changed " + audit.Join(c.Parts)
	case len(changes) == 1 && renamed:
		e.Action = glintv1.AuditAction_AUDIT_ACTION_CONTENT_RENAMED
	case len(changes) == 1 && moved:
		e.Action = glintv1.AuditAction_AUDIT_ACTION_CONTENT_MOVED
	}
	return audit.Record(ctx, tx, e)
}
