// Package idp keeps the OpenID Connect providers people may sign in with,
// which Admins set up in Settings › Sign-in.
package idp

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/secret"
)

var (
	ErrNotFound    = errors.New("identity provider not found")
	ErrIDTaken     = errors.New("another identity provider has this ID")
	ErrIssuerTaken = errors.New("another identity provider has this issuer")
	// ErrOnlyWayIn refuses removing the caller's own only way in.
	ErrOnlyWayIn = errors.New("the identity provider is the caller's only way in")
)

// idPattern is what an ID may be, as the database also checks.
var idPattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

// Provider is an identity provider as Admins see it: never with its secret.
type Provider struct {
	ID        string
	Name      string
	Issuer    string
	ClientID  string
	Enabled   bool
	CreatedAt time.Time
	// People have an identity at it, and OnlyWayIn of them have no other way in.
	People    int
	OnlyWayIn int
	// SCIMEnabled is whether it has a SCIM token, and SCIMPeople are those it
	// manages through SCIM. SCIMProblem is something SCIM couldn't do.
	SCIMEnabled bool
	SCIMPeople  int
	SCIMProblem string
	SCIMOptions
}

// SCIMOptions are whether a provider adds people through SCIM, and as what.
type SCIMOptions struct {
	// AddsPeople lets it make accounts for people without an invitation.
	AddsPeople bool
	// Role is Viewer or Editor.
	Role auth.Role
}

// ErrSCIMRole refuses adding people through SCIM as Admins.
var ErrSCIMRole = errors.New("SCIM adds only Viewers and Editors")

// label is how the audit log writes the options.
func (o SCIMOptions) label() string {
	if !o.AddsPeople {
		return "Only invited people"
	}
	return "Yes, as " + o.Role.WithArticle()
}

func (o SCIMOptions) check() error {
	if o.Role != auth.RoleViewer && o.Role != auth.RoleEditor {
		return ErrSCIMRole
	}
	return nil
}

// Store keeps identity providers, with their client secrets sealed.
type Store struct {
	pool *pgxpool.Pool
	box  *secret.Box
}

func NewStore(pool *pgxpool.Pool, box *secret.Box) *Store {
	return &Store{pool: pool, box: box}
}

// SignInProviders lists the providers that are on, for signing in.
func (s *Store) SignInProviders(ctx context.Context) ([]auth.ProviderConfig, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, name, issuer, client_id, client_secret FROM identity_providers
		WHERE enabled ORDER BY created_at, id`)
	if err != nil {
		return nil, fmt.Errorf("list identity providers: %w", err)
	}
	defer rows.Close()
	var out []auth.ProviderConfig
	for rows.Next() {
		var p auth.ProviderConfig
		var sealed []byte
		if err := rows.Scan(&p.Name, &p.Label, &p.IssuerURL, &p.ClientID, &sealed); err != nil {
			return nil, fmt.Errorf("read identity provider: %w", err)
		}
		if p.ClientSecret, err = s.box.Open(sealed, p.Name); err != nil {
			return nil, fmt.Errorf("open the client secret of %s: %w", p.Name, err)
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// providerColumns reads a Provider, with how many people sign in with it.
// Someone's only way in is an identity there, with no passkey or other identity.
const providerColumns = `p.id, p.name, p.issuer, p.client_id, p.enabled, p.created_at,
	(SELECT count(DISTINCT i.user_id) FROM identities i WHERE i.issuer = p.issuer),
	(SELECT count(DISTINCT i.user_id) FROM identities i WHERE i.issuer = p.issuer
		AND NOT EXISTS (SELECT 1 FROM passkeys k WHERE k.user_id = i.user_id)
		AND NOT EXISTS (SELECT 1 FROM identities o WHERE o.user_id = i.user_id AND o.issuer <> p.issuer)),
	p.scim_token_hash IS NOT NULL,
	(SELECT count(*) FROM scim_links l WHERE l.provider_id = p.id AND NOT l.removed),
	p.scim_problem, p.scim_adds_people, p.scim_role`

func scanProvider(row pgx.Row) (Provider, error) {
	var p Provider
	err := row.Scan(&p.ID, &p.Name, &p.Issuer, &p.ClientID, &p.Enabled, &p.CreatedAt, &p.People, &p.OnlyWayIn,
		&p.SCIMEnabled, &p.SCIMPeople, &p.SCIMProblem, &p.AddsPeople, &p.Role)
	if errors.Is(err, pgx.ErrNoRows) {
		return Provider{}, ErrNotFound
	}
	return p, err
}

// List returns every provider, in the order they were added.
func (s *Store) List(ctx context.Context) ([]Provider, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+providerColumns+` FROM identity_providers p ORDER BY p.created_at, p.id`)
	if err != nil {
		return nil, fmt.Errorf("list identity providers: %w", err)
	}
	defer rows.Close()
	var out []Provider
	for rows.Next() {
		p, err := scanProvider(rows)
		if err != nil {
			return nil, fmt.Errorf("read identity provider: %w", err)
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) get(ctx context.Context, id string) (Provider, error) {
	return scanProvider(s.pool.QueryRow(ctx, `SELECT `+providerColumns+` FROM identity_providers p WHERE p.id = $1`, id))
}

func (p Provider) target() audit.Target {
	return audit.Target{Kind: audit.Provider, ID: p.ID, Name: p.Name}
}

func yesNo(yes bool) string {
	if yes {
		return "Yes"
	}
	return "No"
}

// change runs a change to a provider in a transaction, given how it was, and
// returns how it is after.
func (s *Store) change(ctx context.Context, id string, change func(tx pgx.Tx, before Provider) error) (Provider, error) {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Changes at the same time take turns, so each knows what it changed.
		if _, err := tx.Exec(ctx, `SELECT FROM identity_providers WHERE id = $1 FOR UPDATE`, id); err != nil {
			return fmt.Errorf("wait for other changes: %w", err)
		}
		before, err := scanProvider(tx.QueryRow(ctx, `SELECT `+providerColumns+` FROM identity_providers p WHERE p.id = $1`, id))
		if err != nil {
			return err
		}
		return change(tx, before)
	})
	if err != nil {
		return Provider{}, err
	}
	return s.get(ctx, id)
}

// Create adds a provider, on at once. The people who signed in with PocketID
// before identities had issuers are adopted by it, as the first provider.
func (s *Store) Create(ctx context.Context, p Provider, clientSecret, by string) (Provider, error) {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO identity_providers (id, name, issuer, client_id, client_secret, created_by)
			VALUES ($1, $2, $3, $4, $5, nullif($6, '')::uuid)`,
			p.ID, p.Name, p.Issuer, p.ClientID, s.box.Seal(clientSecret, p.ID), by)
		var exists *pgconn.PgError
		if errors.As(err, &exists) && exists.Code == "23505" {
			if strings.Contains(exists.ConstraintName, "issuer") {
				return ErrIssuerTaken
			}
			return ErrIDTaken
		}
		if err != nil {
			return fmt.Errorf("add identity provider: %w", err)
		}
		if _, err := tx.Exec(ctx, `UPDATE identities SET issuer = $1 WHERE issuer = 'pocketid'`, p.Issuer); err != nil {
			return fmt.Errorf("adopt PocketID identities: %w", err)
		}
		return audit.Record(ctx, tx, audit.Event{
			Action: glintv1.AuditAction_AUDIT_ACTION_PROVIDER_CREATED, Target: p.target(), Detail: p.Issuer,
		})
	})
	if err != nil {
		return Provider{}, err
	}
	return s.get(ctx, p.ID)
}

// Update changes a provider's name, client, and whether it's on. A nil
// clientSecret keeps the stored one.
func (s *Store) Update(ctx context.Context, p Provider, clientSecret *string) (Provider, error) {
	var sealed []byte
	if clientSecret != nil {
		sealed = s.box.Seal(*clientSecret, p.ID)
	}
	return s.change(ctx, p.ID, func(tx pgx.Tx, before Provider) error {
		_, err := tx.Exec(ctx, `
			UPDATE identity_providers
			SET name = $2, client_id = $3, enabled = $4, client_secret = coalesce($5, client_secret), updated_at = now()
			WHERE id = $1`,
			p.ID, p.Name, p.ClientID, p.Enabled, sealed)
		if err != nil {
			return fmt.Errorf("change identity provider: %w", err)
		}
		changes := audit.Changed(
			audit.Change{What: "Name", Before: before.Name, After: p.Name},
			audit.Change{What: "Client ID", Before: before.ClientID, After: p.ClientID},
			audit.Change{What: "Lets people sign in", Before: yesNo(before.Enabled), After: yesNo(p.Enabled)},
		)
		if clientSecret != nil {
			changes = append(changes, audit.Change{What: "Client secret", After: "New"})
		}
		if len(changes) == 0 {
			return nil
		}
		return audit.Record(ctx, tx, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_PROVIDER_CHANGED, Target: p.target(), Changes: changes})
	})
}

// Delete removes a provider and the identities at it, unless it's the only
// way in of the person removing it.
func (s *Store) Delete(ctx context.Context, id, by string) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var issuer, name string
		err := tx.QueryRow(ctx, `SELECT issuer, name FROM identity_providers WHERE id = $1 FOR UPDATE`, id).Scan(&issuer, &name)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("find identity provider: %w", err)
		}
		var otherWays int
		if err := tx.QueryRow(ctx, `
			SELECT (SELECT count(*) FROM passkeys WHERE user_id = $1)
			     + (SELECT count(*) FROM identities WHERE user_id = $1 AND issuer <> $2)`, by, issuer).Scan(&otherWays); err != nil {
			return fmt.Errorf("count ways in: %w", err)
		}
		if otherWays == 0 {
			return ErrOnlyWayIn
		}
		if _, err := tx.Exec(ctx, `DELETE FROM identities WHERE issuer = $1`, issuer); err != nil {
			return fmt.Errorf("remove identities: %w", err)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM identity_providers WHERE id = $1`, id); err != nil {
			return fmt.Errorf("remove identity provider: %w", err)
		}
		return audit.Record(ctx, tx, audit.Event{
			Action: glintv1.AuditAction_AUDIT_ACTION_PROVIDER_DELETED, Target: Provider{ID: id, Name: name}.target(), Detail: issuer,
		})
	})
}

// scimTokenPrefix starts every SCIM token, so one is easy to recognize if it leaks.
const scimTokenPrefix = "glint_scim_"

func hashToken(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

// SetUpSCIM makes a provider a new SCIM token, which replaces any it had. Only
// its hash is kept. A provider setting up SCIM for the first time takes the
// options; one that had a token keeps its own.
func (s *Store) SetUpSCIM(ctx context.Context, id string, o SCIMOptions) (string, Provider, error) {
	if err := o.check(); err != nil {
		return "", Provider{}, err
	}
	token := scimTokenPrefix + rand.Text() + rand.Text()
	p, err := s.change(ctx, id, func(tx pgx.Tx, before Provider) error {
		_, err := tx.Exec(ctx, `
			UPDATE identity_providers SET scim_token_hash = $2,
				scim_adds_people = CASE WHEN scim_token_hash IS NULL THEN $3 ELSE scim_adds_people END,
				scim_role = CASE WHEN scim_token_hash IS NULL THEN $4 ELSE scim_role END,
				updated_at = now()
			WHERE id = $1`, id, hashToken(token), o.AddsPeople, o.Role)
		if err != nil {
			return fmt.Errorf("make SCIM token: %w", err)
		}
		e := audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_SCIM_TOKEN_CREATED, Target: before.target()}
		if before.SCIMEnabled {
			e.Detail = "The one before it stopped working"
		} else {
			e.Changes = []audit.Change{{What: "Adds people", After: o.label()}}
		}
		return audit.Record(ctx, tx, e)
	})
	if err != nil {
		return "", Provider{}, err
	}
	return token, p, nil
}

// UpdateSCIM changes whether a provider adds people, and as what.
func (s *Store) UpdateSCIM(ctx context.Context, id string, o SCIMOptions) (Provider, error) {
	if err := o.check(); err != nil {
		return Provider{}, err
	}
	return s.change(ctx, id, func(tx pgx.Tx, before Provider) error {
		_, err := tx.Exec(ctx, `
			UPDATE identity_providers SET scim_adds_people = $2, scim_role = $3, updated_at = now() WHERE id = $1`,
			id, o.AddsPeople, o.Role)
		if err != nil {
			return fmt.Errorf("change SCIM: %w", err)
		}
		changes := audit.Changed(audit.Change{What: "Adds people", Before: before.SCIMOptions.label(), After: o.label()})
		if len(changes) == 0 {
			return nil
		}
		return audit.Record(ctx, tx, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_SCIM_CHANGED, Target: before.target(), Changes: changes})
	})
}

// SCIMOptionsOf returns a provider's SCIM options.
func (s *Store) SCIMOptionsOf(ctx context.Context, id string) (SCIMOptions, error) {
	var o SCIMOptions
	err := s.pool.QueryRow(ctx, `SELECT scim_adds_people, scim_role FROM identity_providers WHERE id = $1`, id).Scan(&o.AddsPeople, &o.Role)
	if errors.Is(err, pgx.ErrNoRows) {
		return SCIMOptions{}, ErrNotFound
	}
	return o, err
}

// TurnOffSCIM deletes a provider's SCIM token.
func (s *Store) TurnOffSCIM(ctx context.Context, id string) (Provider, error) {
	return s.change(ctx, id, func(tx pgx.Tx, before Provider) error {
		if _, err := tx.Exec(ctx, `UPDATE identity_providers SET scim_token_hash = NULL, scim_problem = '', updated_at = now() WHERE id = $1`, id); err != nil {
			return fmt.Errorf("turn off SCIM: %w", err)
		}
		if !before.SCIMEnabled {
			return nil
		}
		return audit.Record(ctx, tx, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_SCIM_TURNED_OFF, Target: before.target()})
	})
}

// SCIMProvider returns the ID of the provider a SCIM token is for, or
// ErrNotFound. A provider that's off still manages its people.
func (s *Store) SCIMProvider(ctx context.Context, token string) (string, error) {
	if !strings.HasPrefix(token, scimTokenPrefix) {
		return "", ErrNotFound
	}
	var id string
	err := s.pool.QueryRow(ctx, `SELECT id FROM identity_providers WHERE scim_token_hash = $1`, hashToken(token)).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	return id, err
}

// SetSCIMProblem records what SCIM couldn't do, or clears it with "".
func (s *Store) SetSCIMProblem(ctx context.Context, id, problem string) error {
	if _, err := s.pool.Exec(ctx, `UPDATE identity_providers SET scim_problem = $2 WHERE id = $1 AND scim_problem <> $2`, id, problem); err != nil {
		return fmt.Errorf("record SCIM problem: %w", err)
	}
	return nil
}
