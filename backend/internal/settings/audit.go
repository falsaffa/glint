package settings

import (
	"context"

	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
)

// What the audit log says about changes to people and settings.

func userTarget(p person) audit.Target {
	return audit.Target{Kind: audit.User, ID: p.ID, Name: p.Name}
}

func groupTarget(id, name string) audit.Target {
	return audit.Target{Kind: audit.Group, ID: id, Name: name}
}

func (i Invitation) target() audit.Target {
	name := i.Name
	if name == "" {
		name = i.Email
	}
	return audit.Target{Kind: audit.Invitation, ID: i.ID, Name: name}
}

func idsOf(list []person) []string {
	out := make([]string, len(list))
	for i, p := range list {
		out[i] = p.ID
	}
	return out
}

func groupNames(groups []GroupRef) string {
	out := make([]string, len(groups))
	for i, g := range groups {
		out[i] = g.Name
	}
	return audit.Join(out)
}

// recordAccount records what changed about someone's account.
func recordAccount(ctx context.Context, tx pgx.Tx, before, after Account) error {
	target := userTarget(personOf(after))
	if before.Role != after.Role {
		if err := audit.Record(ctx, tx, audit.Event{
			Action: glintv1.AuditAction_AUDIT_ACTION_USER_ROLE_CHANGED, Target: target,
			Changes: []audit.Change{{What: "Role", Before: before.Role.Label(), After: after.Role.Label()}},
		}); err != nil {
			return err
		}
	}
	if before.Deactivated == after.Deactivated {
		return nil
	}
	action := glintv1.AuditAction_AUDIT_ACTION_USER_REACTIVATED
	if after.Deactivated {
		action = glintv1.AuditAction_AUDIT_ACTION_USER_DEACTIVATED
	}
	return audit.Record(ctx, tx, audit.Event{Action: action, Target: target})
}

func recordInvitation(ctx context.Context, tx pgx.Tx, action audit.Action, i Invitation, changes ...audit.Change) error {
	e := audit.Event{Action: action, Target: i.target(), Changes: changes}
	// Its name is often all the entry would say, and it goes to an address.
	if e.Target.Name != i.Email {
		e.Detail = "To " + i.Email
	}
	return audit.Record(ctx, tx, e)
}

// settingsChanged records a change on one of the pages in Settings, unless
// nothing changed.
func settingsChanged(ctx context.Context, tx pgx.Tx, page string, changes ...audit.Change) error {
	changes = audit.Changed(changes...)
	if len(changes) == 0 {
		return nil
	}
	return audit.Record(ctx, tx, audit.Event{
		Action: glintv1.AuditAction_AUDIT_ACTION_SETTINGS_CHANGED,
		Target: audit.Target{Kind: audit.Settings, Name: page}, Changes: changes,
	})
}

// onOff is how the audit log writes a switch.
func onOff(on bool) string {
	if on {
		return "On"
	}
	return "Off"
}

// whoMakesTopLevel is how the audit log writes General's TopLevelFolders.
var whoMakesTopLevel = map[string]string{TopLevelEditors: "Editors and Admins", TopLevelAdmins: "Only Admins"}
