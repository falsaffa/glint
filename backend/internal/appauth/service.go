package appauth

import (
	"context"
	"errors"
	"log/slog"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// Service implements glint.v1.AppService for the website. Every method acts
// for the signed-in person.
type Service struct {
	*Server
}

func failed(action string, err error) error {
	var known *connect.Error
	if errors.As(err, &known) {
		return known
	}
	slog.Error("request failed", "action", action, "error", err)
	return auth.Tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}

func (s *Service) GetAppSetup(ctx context.Context, _ *connect.Request[glintv1.GetAppSetupRequest]) (*connect.Response[glintv1.GetAppSetupResponse], error) {
	on, err := s.enabled(ctx)
	if err != nil {
		return nil, failed("get the setup for AI apps", err)
	}
	return connect.NewResponse(&glintv1.GetAppSetupResponse{McpUrl: s.Resource(), ClientId: LocalClientID, Enabled: on}), nil
}

// A PKCE challenge is a SHA-256 hash in base64url.
var challengePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

// request is an app's request, once checked.
type request struct {
	client   client
	redirect string
	state    string
	// change is whether it asks to make changes as well as read.
	change bool
	// remember is whether it asks to keep what the person tells it.
	remember bool
	// review is whether it asks to review the organization's context, and the
	// person is an admin, who can let it.
	review bool
}

// check checks an app's request. Until the app and its destination are known
// to be good, a problem is shown in Glint, never sent to the app.
func (s *Service) check(ctx context.Context, in *glintv1.AuthorizationRequest) (request, error) {
	if on, err := s.enabled(ctx); err != nil {
		return request{}, err
	} else if !on {
		return request{}, auth.Tell(connect.CodeFailedPrecondition, "An admin has turned off AI apps in this Glint.")
	}
	if in == nil {
		in = &glintv1.AuthorizationRequest{}
	}
	c, err := s.client(ctx, in.GetClientId())
	switch {
	case errors.Is(err, errNotAllowed):
		return request{}, auth.Tell(connect.CodePermissionDenied,
			"This app isn't one this Glint lets ask for access. Whoever runs Glint can add it to GLINT_MCP_APPS.")
	case errors.Is(err, errUnknownClient), errors.Is(err, errPrivate):
		return request{}, auth.Tell(connect.CodeInvalidArgument, "Glint doesn't know this app. Start connecting it again from the app.")
	case err != nil:
		slog.Warn("an app's metadata document didn't work", "client", in.GetClientId(), "error", err)
		return request{}, auth.Tell(connect.CodeFailedPrecondition, "Glint couldn't read what this app says about itself. Try again from the app.")
	}
	if !c.redirects(in.GetRedirectUri()) {
		return request{}, auth.Tell(connect.CodeInvalidArgument, "The app asked to go back to an address it hasn't named as its own, so Glint won't send it there.")
	}
	switch {
	case in.GetResponseType() != "code",
		in.GetCodeChallengeMethod() != "S256" || !challengePattern.MatchString(in.GetCodeChallenge()),
		len(in.GetState()) > 1000,
		in.GetResource() != "" && in.GetResource() != s.Resource():
		return request{}, auth.Tell(connect.CodeInvalidArgument, "The app's request isn't one Glint can approve. Start connecting it again from the app.")
	}
	// Apps may leave out what they want, and then get to ask for everything.
	scopes := strings.Fields(in.GetScope())
	return request{
		client: c, redirect: in.GetRedirectUri(), state: in.GetState(),
		change:   len(scopes) == 0 || slices.Contains(scopes, ScopeChange),
		remember: len(scopes) == 0 || slices.Contains(scopes, ScopeRemember),
		review:   (len(scopes) == 0 || slices.Contains(scopes, ScopeReview)) && isAdmin(ctx),
	}, nil
}

func isAdmin(ctx context.Context) bool { return auth.CurrentUser(ctx).Role == auth.RoleAdmin }

func (s *Service) DescribeAuthorization(ctx context.Context, req *connect.Request[glintv1.DescribeAuthorizationRequest]) (*connect.Response[glintv1.DescribeAuthorizationResponse], error) {
	r, err := s.check(ctx, req.Msg.GetRequest())
	if err != nil {
		return nil, failed("describe an app's request", err)
	}
	return connect.NewResponse(&glintv1.DescribeAuthorizationResponse{
		AppName: r.client.name, AppAddress: r.client.address(),
		AsksToChange: r.change, AsksToRemember: r.remember, AsksToReview: r.review,
	}), nil
}

func (s *Service) Authorize(ctx context.Context, req *connect.Request[glintv1.AuthorizeRequest]) (*connect.Response[glintv1.AuthorizeResponse], error) {
	r, err := s.check(ctx, req.Msg.GetRequest())
	if err != nil {
		return nil, failed("approve an app", err)
	}
	back, _ := url.Parse(r.redirect)
	query := back.Query()
	if r.state != "" {
		query.Set("state", r.state)
	}
	// Tells the app which server answered (RFC 9207).
	query.Set("iss", s.Issuer())
	if !req.Msg.GetAllow() {
		query.Set("error", "access_denied")
		back.RawQuery = query.Encode()
		return connect.NewResponse(&glintv1.AuthorizeResponse{RedirectUrl: back.String()}), nil
	}
	// What it may do is also said in the audit log.
	scopes, may := []string{ScopeRead}, []string{"read"}
	if r.change && req.Msg.GetChange() {
		scopes, may = append(scopes, ScopeChange), append(may, "make changes")
	}
	if r.remember && req.Msg.GetRemember() {
		scopes, may = append(scopes, ScopeRemember), append(may, "remember")
	}
	if r.review && req.Msg.GetReview() {
		scopes, may = append(scopes, ScopeReview), append(may, "review context for everyone")
	}
	code := newToken()
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var grantID string
		err := tx.QueryRow(ctx, `
			INSERT INTO app_grants (user_id, client_id, client_name, scopes) VALUES ($1, $2, $3, $4)
			RETURNING id`, auth.CurrentUser(ctx).ID, r.client.id, r.client.name, scopes).Scan(&grantID)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO app_tokens (token_hash, kind, grant_id, scopes, code_challenge, redirect_uri, expires_at)
			VALUES ($1, 'code', $2, $3, $4, $5, $6)`,
			hash(code), grantID, scopes, req.Msg.GetRequest().GetCodeChallenge(), r.redirect, time.Now().Add(codeDuration))
		if err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{
			Action: glintv1.AuditAction_AUDIT_ACTION_APP_CONNECTED,
			Target: audit.Target{Kind: audit.App, ID: r.client.id, Name: r.client.name}, Detail: "Can " + audit.Join(may),
		})
	})
	if err != nil {
		return nil, failed("approve an app", err)
	}
	query.Set("code", code)
	back.RawQuery = query.Encode()
	return connect.NewResponse(&glintv1.AuthorizeResponse{RedirectUrl: back.String()}), nil
}

func (s *Service) ListConnectedApps(ctx context.Context, _ *connect.Request[glintv1.ListConnectedAppsRequest]) (*connect.Response[glintv1.ListConnectedAppsResponse], error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, client_name, client_id, scopes, created_at, last_used_at FROM app_grants g
		WHERE user_id = $1 AND EXISTS (
			SELECT 1 FROM app_tokens t
			WHERE t.grant_id = g.id AND t.kind IN ('access', 'refresh') AND t.used_at IS NULL AND t.expires_at > now())
		ORDER BY created_at, id`, auth.CurrentUser(ctx).ID)
	if err != nil {
		return nil, failed("list connected apps", err)
	}
	apps, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (*glintv1.ConnectedApp, error) {
		var (
			app      glintv1.ConnectedApp
			scopes   []string
			created  time.Time
			lastUsed *time.Time
		)
		if err := row.Scan(&app.Id, &app.Name, &app.ClientId, &scopes, &created, &lastUsed); err != nil {
			return nil, err
		}
		app.CanChange, app.CanRemember = slices.Contains(scopes, ScopeChange), slices.Contains(scopes, ScopeRemember)
		app.CanReview = slices.Contains(scopes, ScopeReview) && isAdmin(ctx)
		app.ConnectedAt = timestamppb.New(created)
		if lastUsed != nil {
			app.LastUsedAt = timestamppb.New(*lastUsed)
		}
		return &app, nil
	})
	if err != nil {
		return nil, failed("list connected apps", err)
	}
	return connect.NewResponse(&glintv1.ListConnectedAppsResponse{Apps: apps}), nil
}

func (s *Service) DisconnectApp(ctx context.Context, req *connect.Request[glintv1.DisconnectAppRequest]) (*connect.Response[glintv1.DisconnectAppResponse], error) {
	if uuid.Validate(req.Msg.GetId()) != nil {
		return nil, auth.Tell(connect.CodeNotFound, "This app isn't connected any more. Reload the page.")
	}
	// Its tokens go with it, so it stops working at once.
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		app := audit.Target{Kind: audit.App}
		err := tx.QueryRow(ctx, `DELETE FROM app_grants WHERE id = $1 AND user_id = $2 RETURNING client_id, client_name`,
			req.Msg.GetId(), auth.CurrentUser(ctx).ID).Scan(&app.ID, &app.Name)
		if errors.Is(err, pgx.ErrNoRows) {
			return auth.Tell(connect.CodeNotFound, "This app isn't connected any more. Reload the page.")
		}
		if err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_APP_DISCONNECTED, Target: app})
	})
	if err != nil {
		return nil, failed("disconnect an app", err)
	}
	return connect.NewResponse(&glintv1.DisconnectAppResponse{}), nil
}
