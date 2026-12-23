package auth

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/jackc/pgx/v5"
)

// appSignInAge is how recently someone must have signed in on the website for
// AI apps to act as them. Signing in is when the provider checks that they may
// still use Glint, which it doesn't when it gives tokens to an app.
const appSignInAge = 30 * 24 * time.Hour

// AppToken is what a valid access token from an AI app says.
type AppToken struct {
	// User is nil if they never signed in to Glint, not recently enough, or
	// were deactivated.
	User      *User
	Scopes    []string
	ExpiresAt time.Time
}

// AppIssuers are the providers that AI apps can get access tokens from.
func (a *Auth) AppIssuers() []string {
	var issuers []string
	for _, p := range a.providers {
		if p.IssuesAppTokens {
			issuers = append(issuers, p.IssuerURL)
		}
	}
	return issuers
}

// CheckAppToken checks an access token, a JWT, that a provider issued for
// audience. It returns ErrNoSession if no provider vouches for it.
func (a *Auth) CheckAppToken(ctx context.Context, raw, audience string) (AppToken, error) {
	var problems []error
	for _, p := range a.providers {
		if !p.IssuesAppTokens {
			continue
		}
		found, err := p.discover()
		if err != nil {
			return AppToken{}, err
		}
		// Checks the signature, issuer, audience, and expiry. A sign-in token has
		// the app itself as its audience, so it doesn't pass.
		token, err := found.Verifier(&oidc.Config{ClientID: audience}).Verify(ctx, raw)
		if err != nil {
			problems = append(problems, err)
			continue
		}
		var claims struct {
			Scope string `json:"scope"`
		}
		if err := token.Claims(&claims); err != nil {
			return AppToken{}, fmt.Errorf("read access token: %w", err)
		}
		user, err := a.store.recentUser(ctx, p.IssuerURL, token.Subject)
		if err != nil {
			return AppToken{}, err
		}
		return AppToken{User: user, Scopes: strings.Fields(claims.Scope), ExpiresAt: token.Expiry}, nil
	}
	return AppToken{}, fmt.Errorf("%w: %w", ErrNoSession, errors.Join(problems...))
}

// recentUser finds someone who signed in recently and may still, or returns
// nil. Their role is what it is now, whatever it was when the app connected.
func (s *Store) recentUser(ctx context.Context, provider, subject string) (*User, error) {
	var u User
	err := s.pool.QueryRow(ctx, `
		SELECT users.id, users.email, users.name, users.role
		FROM identities JOIN users ON users.id = identities.user_id
		WHERE identities.issuer = $1 AND identities.subject = $2
			AND users.last_sign_in_at > $3 AND users.deactivated_at IS NULL`,
		provider, subject, time.Now().Add(-appSignInAge),
	).Scan(&u.ID, &u.Email, &u.Name, &u.Role)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("look up user: %w", err)
	}
	return &u, nil
}
