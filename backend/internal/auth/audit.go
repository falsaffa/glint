package auth

import (
	"context"
	"errors"
	"log/slog"
	"net/url"

	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
)

// What the audit log says about signing in. These requests have no session
// yet, so who it is comes from what they signed in with.

func actorOf(u User) audit.Actor {
	name := u.Name
	if name == "" {
		name = u.Email
	}
	return audit.Actor{Kind: audit.Person, ID: u.ID, Name: name, Email: u.Email}
}

// asUser returns a context in which the user does things, for a request that
// didn't come with their session.
func asUser(ctx context.Context, db querier, userID string) (context.Context, User, error) {
	u := User{ID: userID}
	if err := db.QueryRow(ctx, `SELECT name, email FROM users WHERE id = $1`, userID).Scan(&u.Name, &u.Email); err != nil {
		return ctx, User{}, err
	}
	return audit.WithActor(ctx, actorOf(u)), u, nil
}

// recordAsUser records something a user did about their own account.
func recordAsUser(ctx context.Context, tx pgx.Tx, userID string, e audit.Event) error {
	ctx, _, err := asUser(ctx, tx, userID)
	if err != nil {
		return err
	}
	return audit.Record(ctx, tx, e)
}

// providerName is what Glint calls the provider with this issuer.
func providerName(ctx context.Context, db querier, issuer string) (string, error) {
	var name string
	err := db.QueryRow(ctx, `SELECT name FROM identity_providers WHERE issuer = $1`, issuer).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		// One that was removed, or in a test.
		if u, err := url.Parse(issuer); err == nil && u.Host != "" {
			return u.Host, nil
		}
		return issuer, nil
	}
	return name, err
}

// recordLinked records that an identity became a way in for the user.
func recordLinked(ctx context.Context, tx pgx.Tx, userID string, id Identity, detail string) error {
	name, err := providerName(ctx, tx, id.Issuer)
	if err != nil {
		return err
	}
	return recordAsUser(ctx, tx, userID, audit.Event{
		Action: glintv1.AuditAction_AUDIT_ACTION_IDENTITY_LINKED,
		Target: audit.Target{Kind: audit.Provider, ID: id.Issuer, Name: name}, Detail: detail,
	})
}

// recordRefused records that someone Glint could tell wasn't let in. The same
// person again within the hour isn't recorded. It changes nothing for them if
// it fails.
func (s *Store) recordRefused(ctx context.Context, who audit.Actor, why string) {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		return audit.RecordHourly(audit.WithActor(ctx, who), tx, audit.Event{
			Action: glintv1.AuditAction_AUDIT_ACTION_SIGN_IN_REFUSED, Detail: why,
		})
	})
	if err != nil {
		slog.Error("couldn't record a refused sign-in", "error", err)
	}
}

const (
	becauseDeactivated = "Their account is deactivated"
	becauseNotInvited  = "They haven't been invited"
)

// refusedUser records that a deactivated user wasn't let in.
func (s *Store) refusedUser(ctx context.Context, userID string) {
	_, u, err := asUser(ctx, s.pool, userID)
	if err != nil {
		slog.Error("couldn't record a refused sign-in", "error", err)
		return
	}
	s.recordRefused(ctx, actorOf(u), becauseDeactivated)
}

// refusedIdentity records that someone who signed in with a provider wasn't
// let in.
func (s *Store) refusedIdentity(ctx context.Context, id Identity, reason error) {
	if errors.Is(reason, ErrDeactivated) {
		var userID string
		err := s.pool.QueryRow(ctx, `SELECT user_id::text FROM identities WHERE issuer = $1 AND subject = $2`, id.Issuer, id.Subject).Scan(&userID)
		if err == nil {
			s.refusedUser(ctx, userID)
			return
		}
	}
	name, why := id.Name, becauseNotInvited
	if name == "" {
		name = id.Email
	}
	if errors.Is(reason, ErrDeactivated) {
		why = becauseDeactivated
	}
	s.recordRefused(ctx, audit.Actor{Kind: audit.Unknown, Name: name, Email: id.Email}, why)
}
