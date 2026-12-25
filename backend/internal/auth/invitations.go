package auth

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/notify"
)

// Invitation is an invitation whose link still works, as its page shows it.
// Admins make them in settings.
type Invitation struct {
	ID    string
	Name  string
	Email string
	Role  Role
	// InvitedBy is the admin's name, or "" if they've gone.
	InvitedBy string
}

// Invitation returns the invitation with this link's token, if it still works.
// It returns ErrLinkUnknown, ErrLinkExpired, or ErrLinkUsed if not.
func (s *Store) Invitation(ctx context.Context, token string) (Invitation, error) {
	return findInvitation(ctx, s.pool, token, false)
}

// findInvitation returns the invitation with this token if its link still
// works. forUpdate locks it, inside a transaction.
func findInvitation(ctx context.Context, db querier, token string, forUpdate bool) (Invitation, error) {
	if token == "" || len(token) > 100 {
		return Invitation{}, ErrLinkUnknown
	}
	lock := ""
	if forUpdate {
		lock = " FOR UPDATE OF i"
	}
	var (
		i       Invitation
		expires time.Time
		used    bool
	)
	err := db.QueryRow(ctx, `
		SELECT i.id, i.name, i.email, i.role, coalesce(inviter.name, ''), i.expires_at, i.used_at IS NOT NULL
		FROM invitations i LEFT JOIN users inviter ON inviter.id = i.invited_by
		WHERE i.token_hash = $1`+lock, hash(token),
	).Scan(&i.ID, &i.Name, &i.Email, &i.Role, &i.InvitedBy, &expires, &used)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		// Resending an invitation replaces its link, so the old one is unknown.
		return Invitation{}, ErrLinkUnknown
	case err != nil:
		return Invitation{}, fmt.Errorf("look up invitation: %w", err)
	case used:
		return Invitation{}, ErrLinkUsed
	case !expires.After(time.Now()):
		return Invitation{}, ErrLinkExpired
	}
	return i, nil
}

// useInvitation makes an account with add, from the invitation with this
// token, and uses it up. The account joins the invitation's groups.
func useInvitation(ctx context.Context, tx pgx.Tx, token string, add func(Invitation) (string, error)) (string, error) {
	invitation, err := findInvitation(ctx, tx, token, true)
	if err != nil {
		return "", err
	}
	userID, err := add(invitation)
	if err != nil {
		return "", err
	}
	_, err = tx.Exec(ctx, `UPDATE invitations SET used_at = now(), used_by = $2 WHERE id = $1`, invitation.ID, userID)
	if err != nil {
		return "", err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO group_members (group_id, user_id)
		SELECT group_id, $2 FROM invitation_groups WHERE invitation_id = $1
		ON CONFLICT DO NOTHING`, invitation.ID, userID)
	if err != nil {
		return "", err
	}
	return userID, notifyJoined(ctx, tx, userID, invitation)
}

// notifyJoined tells the admins that someone used their invitation.
func notifyJoined(ctx context.Context, tx pgx.Tx, userID string, i Invitation) error {
	var name string
	if err := tx.QueryRow(ctx, `SELECT coalesce(nullif(name, ''), email) FROM users WHERE id = $1`, userID).Scan(&name); err != nil {
		return err
	}
	detail := "As " + i.Role.WithArticle()
	if i.InvitedBy != "" {
		detail += ", invited by " + i.InvitedBy
	}
	if err := recordJoined(ctx, tx, userID, detail); err != nil {
		return err
	}
	return notify.Admins(ctx, tx, notify.Actor{ID: userID, Name: name}, notify.Event{
		Title: name + " joined Glint", Detail: detail, Target: notify.Target{Kind: notify.User, ID: userID},
	})
}

// recordJoined records that someone made their account.
func recordJoined(ctx context.Context, tx pgx.Tx, userID, detail string) error {
	return recordAsUser(ctx, tx, userID, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_USER_JOINED, Detail: detail})
}

// JoinWithIdentity uses an invitation's link to make an account whose way in
// is a provider's identity, and returns their session's token. The link is
// the proof, so the provider's email needn't be the invitation's. The account
// takes the provider's name and email, or the invitation's if it gives none.
// Someone whose identity has an account already is signed in to it, and the
// invitation is left for its person.
func (s *Store) JoinWithIdentity(ctx context.Context, id Identity, token string) (string, error) {
	return s.join(ctx, "With an invitation", func(tx pgx.Tx) (string, error) {
		userID, err := signInUser(ctx, tx, id)
		if !errors.Is(err, errNoAccount) {
			return userID, err
		}
		return useInvitation(ctx, tx, token, func(i Invitation) (string, error) {
			if id.Name == "" {
				id.Name = i.Name
			}
			if id.Email == "" {
				id.Email = i.Email
			}
			return addUser(ctx, tx, id, i.Role)
		})
	})
}

// join makes or finds an account with add, and returns its new session's token.
// how says what they signed in with.
func (s *Store) join(ctx context.Context, how string, add func(pgx.Tx) (string, error)) (string, error) {
	session := newToken()
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockSignIn(ctx, tx); err != nil {
			return err
		}
		userID, err := add(tx)
		if err != nil {
			return err
		}
		return startSession(ctx, tx, userID, session, how)
	})
	if err != nil {
		return "", err
	}
	return session, nil
}

// describeInvitation tells an invitation's page whether its link works, and
// what it's for.
func (a *Auth) describeInvitation(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	i, err := a.store.Invitation(r.Context(), r.PathValue("token"))
	if reason := linkReason(err); reason != "" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": reason})
		return
	}
	if err != nil {
		slog.Error("opening an invitation failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"name": i.Name, "email": i.Email, "role": string(i.Role), "invitedBy": i.InvitedBy})
}
