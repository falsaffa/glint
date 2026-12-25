package auth

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// attemptDuration is how long someone has to sign in at the provider. Someone
// new may make an account there on the way, so it lasts a while.
const attemptDuration = 30 * time.Minute

// errNoAttempt means a sign-in was answered already, expired, or was never
// begun in this browser.
var errNoAttempt = errors.New("no such sign-in attempt")

// saveAttempt remembers a sign-in with a provider that's under way, and
// returns its ID for the browser's cookie.
func (s *Store) saveAttempt(ctx context.Context, provider string, a attempt) (string, error) {
	var id string
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM sign_in_attempts WHERE expires_at <= now()`); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
			INSERT INTO sign_in_attempts (provider, state, nonce, verifier, kind, user_id, expires_at)
			VALUES ($1, $2, $3, $4, $5, nullif($6, '')::uuid, $7) RETURNING id`,
			provider, a.state, a.nonce, a.verifier, a.kind, a.userID, time.Now().Add(attemptDuration)).Scan(&id)
	})
	if err != nil {
		return "", fmt.Errorf("save sign-in attempt: %w", err)
	}
	return id, nil
}

// takeAttempt returns the attempt with this ID at the provider, and forgets
// it, so it can be answered only once. It returns errNoAttempt if there's none.
func (s *Store) takeAttempt(ctx context.Context, provider, id string) (attempt, error) {
	if uuid.Validate(id) != nil {
		return attempt{}, errNoAttempt
	}
	var a attempt
	err := s.pool.QueryRow(ctx, `
		DELETE FROM sign_in_attempts WHERE id = $1 AND provider = $2 AND expires_at > now()
		RETURNING state, nonce, verifier, kind, coalesce(user_id::text, '')`,
		id, provider).Scan(&a.state, &a.nonce, &a.verifier, &a.kind, &a.userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return attempt{}, errNoAttempt
	}
	if err != nil {
		return attempt{}, fmt.Errorf("take sign-in attempt: %w", err)
	}
	return a, nil
}
