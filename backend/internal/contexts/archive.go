package contexts

import (
	"context"
	"errors"
	"fmt"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/notify"
)

// An archived entry keeps its history, and only its own page and the list of
// archived ones have it. Nothing else reads one: not AI apps, search, or the
// check for names that are taken.

// ErrInUse means an entry isn't archived.
var ErrInUse = errors.New("entry isn't archived")

// Archive takes an entry out of use, and tells whoever had suggestions about it
// waiting.
func (s *Store) Archive(ctx context.Context, by saving, id string) error {
	return s.locked(ctx, func(tx pgx.Tx) error { return archive(ctx, tx, by, id, nil) })
}

// archive archives an entry, whose owner is by.owner, or none for the
// organization's. as is the suggestion to, whose owner is told apart, or nil.
func archive(ctx context.Context, tx pgx.Tx, by saving, id string, as *Suggestion) error {
	var name string
	err := tx.QueryRow(ctx, `
		UPDATE context_entries SET archived_at = now(), archived_by = $3, version = version + 1
		WHERE id = $1 AND coalesce(owner_id::text, '') = $2 AND archived_at IS NULL RETURNING name`, id, by.owner, by.userID).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if err := repeatVersion(ctx, tx, by, id, "archived"); err != nil || by.owner != "" {
		return err
	}
	var except, about string
	if as != nil {
		except, about = as.ID, as.SuggesterID
	}
	if err := record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_ARCHIVED, aboutEntry(id, name), about, by.detail); err != nil {
		return err
	}
	rows, err := tx.Query(ctx, `
		UPDATE context_suggestions SET status = 'declined', answer = 'The entry was archived.', decided_by = $3, decided_app = $4, decided_at = now()
		WHERE entry_id = $1 AND status = 'open' AND id::text <> $2 RETURNING coalesce(suggested_by::text, '')`, id, except, by.userID, by.approvedApp)
	if err != nil {
		return err
	}
	owners, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	// Nobody has two waiting about one entry.
	for _, owner := range owners {
		if err := notify.One(ctx, tx, by.actor, owner, notify.Event{
			Title:  fmt.Sprintf("%s archived %s", by.actor.Name, name),
			Detail: "Your suggestion about it was closed.",
			Target: notify.Target{Kind: notify.Context, ID: id},
		}); err != nil {
			return err
		}
	}
	return nil
}

// Restore puts an archived entry back as it was, unless its names were taken
// since.
func (s *Store) Restore(ctx context.Context, by saving, e Entry) error {
	return s.locked(ctx, func(tx pgx.Tx) error {
		if err := checkNames(ctx, tx, by.owner, e.ID, e.Content); err != nil {
			return err
		}
		if err := checkRoom(ctx, tx, by.owner); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `
			UPDATE context_entries SET archived_at = NULL, archived_by = NULL, version = version + 1
			WHERE id = $1 AND coalesce(owner_id::text, '') = $2 AND archived_at IS NOT NULL`, e.ID, by.owner)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrInUse
		}
		if err := repeatVersion(ctx, tx, by, e.ID, "restored"); err != nil || by.owner != "" {
			return err
		}
		return record(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONTENT_RESTORED, aboutEntry(e.ID, e.Name), "")
	})
}

// repeatVersion adds what happened to an entry to its history. What it says is
// the same as in the version before.
func repeatVersion(ctx context.Context, tx pgx.Tx, by saving, id, event string) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO context_versions (entry_id, version, content, reason, saved_by, suggested_by, app, approved_app, event)
		SELECT v.entry_id, e.version, v.content, $2, $3, nullif($4, '')::uuid, $5, $6, $7
		FROM context_versions v JOIN context_entries e ON e.id = v.entry_id
		WHERE e.id = $1 AND v.version = e.version - 1`, id, by.reason, by.userID, by.suggestedBy, by.app, by.approvedApp, event)
	return err
}

// theirs is an entry that the user can archive, restore, or delete for good,
// archived or not, and who does it: the organization's for admins, and someone's
// own for them.
func (s *Service) theirs(ctx context.Context, id string) (Entry, saving, error) {
	user := auth.CurrentUser(ctx)
	by := saving{userID: user.ID, actor: actor(ctx), app: auth.AppName(ctx)}
	e, err := s.getAny(ctx, id)
	switch {
	case err != nil:
		return e, by, err
	case e.OwnerID == "":
		return e, by, auth.RequireAdmin(ctx)
	case e.OwnerID != user.ID:
		return e, by, errNotTheirs
	}
	by.owner = user.ID
	return e, by, nil
}

func (s *Service) ArchiveContext(ctx context.Context, req *connect.Request[glintv1.ArchiveContextRequest]) (*connect.Response[glintv1.ArchiveContextResponse], error) {
	reason, err := cleanText(req.Msg.Reason, "reason")
	if err != nil {
		return nil, err
	}
	e, by, err := s.theirs(ctx, req.Msg.Id)
	if err == nil {
		by.reason = reason
		err = s.Store.Archive(ctx, by, e.ID)
	}
	if err != nil {
		return nil, fail("archive context", err)
	}
	return connect.NewResponse(&glintv1.ArchiveContextResponse{}), nil
}

func (s *Service) RestoreContext(ctx context.Context, req *connect.Request[glintv1.RestoreContextRequest]) (*connect.Response[glintv1.RestoreContextResponse], error) {
	e, by, err := s.theirs(ctx, req.Msg.Id)
	if err == nil {
		err = s.Store.Restore(ctx, by, e)
	}
	var taken *TakenError
	if errors.As(err, &taken) {
		whose := "the organization's"
		if taken.Own {
			whose = "your own"
		}
		return nil, auth.Tell(connect.CodeAlreadyExists, fmt.Sprintf(
			"“%s” is a name of %s “%s” now, where this would apply too. Rename or archive that one first.", taken.Name, whose, taken.By))
	}
	if err != nil {
		return nil, fail("restore context", err)
	}
	return connect.NewResponse(&glintv1.RestoreContextResponse{}), nil
}

// ForgetContext archives an entry of the user's own, for their AI apps.
func (s *Service) ForgetContext(ctx context.Context, req *connect.Request[glintv1.ForgetContextRequest]) (*connect.Response[glintv1.ForgetContextResponse], error) {
	old, err := s.ownEntry(ctx, req.Msg.Id)
	if err == nil {
		err = s.Store.Archive(ctx, saving{userID: old.OwnerID, owner: old.OwnerID, app: auth.AppName(ctx)}, old.ID)
	}
	if err != nil {
		return nil, fail("forget context", err)
	}
	return connect.NewResponse(&glintv1.ForgetContextResponse{}), nil
}

// DeleteContext deletes an entry for good, with its history.
func (s *Service) DeleteContext(ctx context.Context, req *connect.Request[glintv1.DeleteContextRequest]) (*connect.Response[glintv1.DeleteContextResponse], error) {
	e, by, err := s.theirs(ctx, req.Msg.Id)
	if err == nil {
		err = s.Store.Delete(ctx, by, e.ID)
	}
	if err != nil {
		return nil, fail("delete context", err)
	}
	return connect.NewResponse(&glintv1.DeleteContextResponse{}), nil
}
