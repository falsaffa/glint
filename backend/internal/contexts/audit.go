package contexts

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
)

// The audit log has what changes the organization's entries, and suggestions
// about them. It has nothing about someone's own, which affect only them, and
// never says what an entry says: its history has that.

func aboutEntry(id, name string) audit.Target {
	return audit.Target{Kind: audit.Context, ID: id, Name: name}
}

// record adds an entry to the audit log. details are left out if they're empty.
func record(ctx context.Context, tx pgx.Tx, action audit.Action, t audit.Target, about string, details ...string) error {
	e := audit.Event{Action: action, Target: t, Detail: joined(details)}
	if about != "" {
		e.About = []string{about}
	}
	return audit.Record(ctx, tx, e)
}

func joined(details []string) string {
	return strings.Join(slices.DeleteFunc(details, func(d string) bool { return d == "" }), ". ")
}

// from says whose suggestion something was, if it was one.
func (sug Suggestion) from() string {
	who := sug.SuggestedBy
	if who == "" {
		who = "someone who's gone"
	}
	return "Suggested by " + who
}

// recordUpdate records which parts of an entry changed, if any did. version is
// the one before.
func recordUpdate(ctx context.Context, tx pgx.Tx, by saving, id string, version int64, c Content) error {
	var (
		data []byte
		was  Content
	)
	if err := tx.QueryRow(ctx, `SELECT `+withoutHeld("content")+` FROM context_versions WHERE entry_id = $1 AND version = $2`, id, version).Scan(&data); err != nil {
		return err
	}
	if err := json.Unmarshal(data, &was); err != nil {
		return err
	}
	e := audit.Event{
		Action: glintv1.AuditAction_AUDIT_ACTION_CONTENT_CHANGED, Target: aboutEntry(id, c.Name),
		Changes: audit.Changed(audit.Change{What: "Name", Before: was.Name, After: c.Name}),
	}
	// Only what one of them has besides the parts before it.
	var parts []string
	for _, part := range []struct {
		name string
		copy func(to *Content)
	}{
		{"type", func(to *Content) { to.Type = c.Type }},
		{"other names", func(to *Content) { to.OtherNames = c.OtherNames }},
		{"meaning", func(to *Content) { to.Meaning = c.Meaning }},
		{"where it applies", func(to *Content) { to.Everywhere, to.Connections = c.Everywhere, c.Connections }},
		{"condition", func(to *Content) { to.Segments = c.Segments }},
		{"chart", func(to *Content) { to.Charts = c.Charts }},
		{"attachments", func(to *Content) { to.Attachments = c.Attachments }},
		{"tables", func(to *Content) { to.Tables = c.Tables }},
	} {
		next := was
		part.copy(&next)
		if !next.same(was) {
			parts = append(parts, part.name)
		}
	}
	// A segment's or metric's tables follow from its SQL.
	if len(parts) > 1 && parts[len(parts)-1] == "tables" {
		parts = parts[:len(parts)-1]
	}
	details := []string{by.detail}
	switch {
	case len(parts) > 0:
		details = []string{"Changed " + audit.Join(parts), by.detail}
	case len(e.Changes) > 0:
		e.Action = glintv1.AuditAction_AUDIT_ACTION_CONTENT_RENAMED
	default:
		return nil
	}
	e.Detail = joined(details)
	if by.suggestedBy != "" {
		e.About = []string{by.suggestedBy}
	}
	return audit.Record(ctx, tx, e)
}
