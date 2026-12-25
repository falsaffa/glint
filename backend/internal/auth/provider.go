package auth

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

// ProviderConfig describes an OpenID Connect provider.
type ProviderConfig struct {
	// Name identifies the provider in URLs.
	Name string
	// Label is shown on the sign-in button.
	Label        string
	IssuerURL    string
	ClientID     string
	ClientSecret string
}

type provider struct {
	ProviderConfig
	redirectURL string

	mu         sync.Mutex
	discovered *oidc.Provider
}

// attempt is a sign-in with a provider that's under way. Glint keeps it, and
// the browser's cookie names it, so a callback is tied to the browser that
// started it.
type attempt struct {
	state    string
	nonce    string
	verifier string
	// kind is what it's for beyond signing in, one of the kinds below.
	kind string
	// token is the token of the link it began with, if any. It's kept only in
	// the browser's cookie, never in the database.
	token string
	// userID is who began adding the identity to their account, for kindAdd.
	userID string
}

// What signing in with a provider can be for, beyond signing in.
const (
	// kindInvite joins with an invitation's link.
	kindInvite = "invite"
	// kindSetup makes the first Admin with a setup link.
	kindSetup = "setup"
	// kindLink adds the identity with a sign-in link, then signs in.
	kindLink = "link"
	// kindAdd adds the identity to whoever began it, who must be signed in.
	kindAdd = "add"
)

var providerHTTP = &http.Client{Timeout: 10 * time.Second}

// discover fetches the provider's settings on first use rather than on startup,
// so Glint can start while the provider is down.
func (p *provider) discover() (*oidc.Provider, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.discovered == nil {
		// The provider keeps this context to fetch signing keys later, so it
		// must outlive the request.
		ctx := oidc.ClientContext(context.Background(), providerHTTP)
		found, err := oidc.NewProvider(ctx, p.IssuerURL)
		if err != nil {
			return nil, fmt.Errorf("discover %s: %w", p.Name, err)
		}
		p.discovered = found
	}
	return p.discovered, nil
}

func (p *provider) oauth(found *oidc.Provider) *oauth2.Config {
	return &oauth2.Config{
		ClientID:     p.ClientID,
		ClientSecret: p.ClientSecret,
		Endpoint:     found.Endpoint(),
		RedirectURL:  p.redirectURL,
		Scopes:       []string{oidc.ScopeOpenID, "profile", "email"},
	}
}

// loginURL is where to send the browser to sign in.
func (p *provider) loginURL(a attempt) (string, error) {
	found, err := p.discover()
	if err != nil {
		return "", err
	}
	return p.oauth(found).AuthCodeURL(a.state, oidc.Nonce(a.nonce), oauth2.S256ChallengeOption(a.verifier)), nil
}

// identify exchanges the code from a callback for a verified identity.
func (p *provider) identify(ctx context.Context, code string, a attempt) (Identity, error) {
	found, err := p.discover()
	if err != nil {
		return Identity{}, err
	}
	ctx = oidc.ClientContext(ctx, providerHTTP)
	token, err := p.oauth(found).Exchange(ctx, code, oauth2.VerifierOption(a.verifier))
	if err != nil {
		return Identity{}, fmt.Errorf("exchange code: %w", err)
	}
	raw, ok := token.Extra("id_token").(string)
	if !ok {
		return Identity{}, errors.New("provider returned no ID token")
	}
	idToken, err := found.Verifier(&oidc.Config{ClientID: p.ClientID}).Verify(ctx, raw)
	if err != nil {
		return Identity{}, fmt.Errorf("verify ID token: %w", err)
	}
	if subtle.ConstantTimeCompare([]byte(idToken.Nonce), []byte(a.nonce)) != 1 {
		return Identity{}, errors.New("ID token has the wrong nonce")
	}
	var claims struct {
		Email string `json:"email"`
		Name  string `json:"name"`
		// Some providers send "true" as a string.
		EmailVerified any `json:"email_verified"`
	}
	if err := idToken.Claims(&claims); err != nil {
		return Identity{}, fmt.Errorf("read ID token: %w", err)
	}
	verified := claims.EmailVerified == true || claims.EmailVerified == "true"
	return Identity{Issuer: p.IssuerURL, Subject: idToken.Subject, Email: claims.Email, Name: claims.Name, EmailVerified: verified}, nil
}
