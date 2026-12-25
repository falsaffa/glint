package folders

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
)

var (
	// ErrBelowInherited means a grant is lower than one from a folder above,
	// which passes down regardless.
	ErrBelowInherited = errors.New("grant is below what's inherited")
	// ErrMyFolderAdmin means a grant of Admin on a My Folder, which has only
	// its owner as Admin.
	ErrMyFolderAdmin = errors.New("a My Folder has one admin")
)

// Grants is who has access to a folder, for those who manage it.
type Grants struct {
	Grants    []access.Grant
	Inherited []access.Inherited
	// Owner is set when the folder is in someone's My Folder: they're its Admin.
	Owner    *access.Principal
	MyFolder bool
}

// loader finds a folder, and checks that the user may manage its grants.
type loader func(ctx context.Context, tx pgx.Tx, id, lock string) (Folder, error)

// asFolderAdmin needs Admin on the folder.
func asFolderAdmin(ctx context.Context, tx pgx.Tx, id, lock string) (Folder, error) {
	return CanAccess(ctx, tx, id, access.Admin, lock)
}

// asAdmin needs the Admin role, and no access to the folder: it's how
// Settings › Content reaches every folder.
func asAdmin(ctx context.Context, tx pgx.Tx, id, lock string) (Folder, error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return Folder{}, err
	}
	return scan(tx.QueryRow(ctx, `SELECT `+columns+` FROM folders WHERE id = $1`+lock, id))
}

// Grants returns a folder's grants and those it inherits. It needs Admin.
func (s *Store) Grants(ctx context.Context, id string) (Grants, error) {
	return s.grants(ctx, id, asFolderAdmin)
}

// GrantsAsAdmin is Grants for an admin, on any folder.
func (s *Store) GrantsAsAdmin(ctx context.Context, id string) (Grants, error) {
	return s.grants(ctx, id, asAdmin)
}

func (s *Store) grants(ctx context.Context, id string, load loader) (Grants, error) {
	var out Grants
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		folder, err := load(ctx, tx, id, NoLock)
		if err != nil {
			return err
		}
		out, err = grants(ctx, tx, folder)
		return err
	})
	return out, err
}

func grants(ctx context.Context, tx pgx.Tx, folder Folder) (Grants, error) {
	out := Grants{MyFolder: folder.MyFolder}
	var err error
	if out.Grants, err = access.Grants(ctx, tx, folder.ID); err != nil {
		return Grants{}, err
	}
	if out.Inherited, err = access.InheritedGrants(ctx, tx, folder.ID); err != nil {
		return Grants{}, err
	}
	owner, ok, err := access.Owner(ctx, tx, folder.ID)
	if err != nil {
		return Grants{}, err
	}
	if ok {
		out.Owner = &owner
	}
	return out, nil
}

// SetGrants replaces a folder's grants. It needs Admin. A grant can't be lower
// than what the folders above give the same user or group, and a My Folder
// can't grant Admin. A grant to the owner of the My Folder it's in adds
// nothing, so it is dropped.
func (s *Store) SetGrants(ctx context.Context, id string, list []access.Grant) error {
	return s.setGrants(ctx, id, list, asFolderAdmin)
}

// SetGrantsAsAdmin is SetGrants for an admin, on any folder.
func (s *Store) SetGrantsAsAdmin(ctx context.Context, id string, list []access.Grant) error {
	return s.setGrants(ctx, id, list, asAdmin)
}

func (s *Store) setGrants(ctx context.Context, id string, list []access.Grant, load loader) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		folder, err := load(ctx, tx, id, LockUpdate)
		if err != nil {
			return err
		}
		current, err := grants(ctx, tx, folder)
		if err != nil {
			return err
		}
		inherited := map[string]access.Level{}
		for _, g := range current.Inherited {
			inherited[g.Key()] = g.Level
		}
		var keep []access.Grant
		for _, g := range list {
			if current.Owner != nil && g.UserID == current.Owner.UserID {
				continue
			}
			if folder.MyFolder && g.Level == access.Admin {
				return ErrMyFolderAdmin
			}
			if g.Level < inherited[g.Key()] {
				return ErrBelowInherited
			}
			keep = append(keep, g)
		}
		if err := access.SetGrants(ctx, tx, id, auth.CurrentUser(ctx).ID, keep); err != nil {
			return err
		}
		after, err := access.Grants(ctx, tx, id)
		if err != nil {
			return err
		}
		return access.RecordSharing(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_SHARED, folder.Target(), current.Grants, after, access.Level.Label)
	})
}

// AccessChange is how a move changes a principal's access.
type AccessChange struct {
	access.Principal
	Before, After access.Level
}

// Moving is what PreviewMove previews: a folder, or a chart or dashboard,
// which takes its folder's access and keeps its own grants.
type Moving struct {
	FolderID string
	Kind     access.Kind
	ItemID   string
}

// PreviewMove says who would gain or lose access if something moved from one
// folder to another. An empty from or to is the top level, which grants
// nothing.
func (s *Store) PreviewMove(ctx context.Context, what Moving, from, to string) ([]AccessChange, error) {
	var changes []AccessChange
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		for _, id := range []string{what.FolderID, from, to} {
			if id != "" {
				if _, err := CanAccess(ctx, tx, id, access.Viewer, NoLock); err != nil {
					return err
				}
			}
		}
		var own []string
		if what.FolderID != "" {
			own = []string{what.FolderID}
		}
		// An item's own grants go with it, wherever it is.
		var itemGrants []access.Grant
		if what.ItemID != "" {
			if err := access.CanOpen(ctx, tx, auth.CurrentUser(ctx), what.Kind, what.ItemID); errors.Is(err, access.ErrNotFound) {
				return ErrNotFound
			} else if err != nil {
				return err
			}
			var err error
			if itemGrants, err = access.ItemGrants(ctx, tx, what.Kind, what.ItemID); err != nil {
				return err
			}
		}
		holders := func(where string) (map[string]access.Grant, error) {
			var path []string
			if where != "" {
				path = []string{where}
			}
			found, err := access.Holders(ctx, tx, own, path)
			if err != nil {
				return nil, err
			}
			// The owner of a My Folder is Admin of everything in it.
			owner, ok, err := access.Owner(ctx, tx, where)
			if err != nil {
				return nil, err
			}
			if ok {
				found[owner.Key()] = access.Grant{Principal: owner, Level: access.Admin}
			}
			for _, g := range itemGrants {
				if g.Level > found[g.Key()].Level {
					found[g.Key()] = g
				}
			}
			return found, nil
		}
		before, err := holders(from)
		if err != nil {
			return err
		}
		after, err := holders(to)
		if err != nil {
			return err
		}
		for key, g := range after {
			if g.Level != before[key].Level {
				changes = append(changes, AccessChange{Principal: g.Principal, Before: before[key].Level, After: g.Level})
			}
		}
		for key, g := range before {
			if _, ok := after[key]; !ok {
				changes = append(changes, AccessChange{Principal: g.Principal, Before: g.Level, After: access.None})
			}
		}
		return nil
	})
	return changes, err
}

// Shared lists what's shared with the user, for Shared with me.
func (s *Store) Shared(ctx context.Context) ([]access.Shared, error) {
	return access.SharedWith(ctx, s.pool, auth.CurrentUser(ctx))
}

// SearchPrincipals finds users and groups to share with.
func (s *Store) SearchPrincipals(ctx context.Context, query string) ([]access.Principal, error) {
	return access.Search(ctx, s.pool, query, 20)
}
