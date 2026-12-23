package idp

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"connectrpc.com/connect"
	"github.com/coreos/go-oidc/v3/oidc"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// Service implements IdentityProviderService, for Admins.
type Service struct {
	Store   *Store
	BaseURL *url.URL
	// Discover reads a provider's discovery document, and fails if Glint can't
	// or its issuer differs. Tests may replace it.
	Discover func(ctx context.Context, issuer string) error
}

var discoveryHTTP = &http.Client{Timeout: 10 * time.Second}

// Discover reads the discovery document at issuer, as signing in will.
func Discover(ctx context.Context, issuer string) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	_, err := oidc.NewProvider(oidc.ClientContext(ctx, discoveryHTTP), issuer)
	return err
}

// SCIMURL is where providers send SCIM requests.
func (s *Service) SCIMURL() string {
	return s.BaseURL.JoinPath("scim", "v2").String()
}

func (s *Service) callbackBase() string {
	return s.BaseURL.JoinPath("auth", "oidc").String() + "/"
}

func (s *Service) toProto(p Provider) *glintv1.IdentityProvider {
	return &glintv1.IdentityProvider{
		Id: p.ID, Name: p.Name, Issuer: p.Issuer, ClientId: p.ClientID, Enabled: p.Enabled,
		CallbackUrl: s.callbackBase() + p.ID + "/callback",
		People:      int32(p.People), OnlyWayIn: int32(p.OnlyWayIn), CreatedAt: timestamppb.New(p.CreatedAt),
		ScimEnabled: p.SCIMEnabled, ScimPeople: int32(p.SCIMPeople), ScimProblem: p.SCIMProblem,
		ScimAddsPeople: p.AddsPeople, ScimRole: auth.RoleToProto(p.Role),
	}
}

func (s *Service) ListIdentityProviders(ctx context.Context, _ *connect.Request[glintv1.ListIdentityProvidersRequest]) (*connect.Response[glintv1.ListIdentityProvidersResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	providers, err := s.Store.List(ctx)
	if err != nil {
		return nil, fail("list identity providers", err)
	}
	out := &glintv1.ListIdentityProvidersResponse{CallbackBase: s.callbackBase(), ScimUrl: s.SCIMURL()}
	for _, p := range providers {
		out.Providers = append(out.Providers, s.toProto(p))
	}
	return connect.NewResponse(out), nil
}

// checkName and checkClient return what's wrong with a provider's settings, if anything.
func checkName(name string) string {
	switch {
	case name == "":
		return "Give the provider a name, which its buttons show."
	case len([]rune(name)) > 40:
		return "The name can be at most 40 characters."
	}
	return ""
}

func checkClient(clientID string) string {
	if clientID == "" {
		return "Enter the client ID the provider gave Glint."
	}
	return ""
}

func (s *Service) CreateIdentityProvider(ctx context.Context, req *connect.Request[glintv1.CreateIdentityProviderRequest]) (*connect.Response[glintv1.CreateIdentityProviderResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	m := req.Msg
	p := Provider{ID: m.Id, Name: strings.TrimSpace(m.Name), Issuer: strings.TrimSpace(m.Issuer), ClientID: strings.TrimSpace(m.ClientId)}
	if problem := checkName(p.Name); problem != "" {
		return nil, invalid(problem)
	}
	if !idPattern.MatchString(p.ID) || len(p.ID) > 40 {
		return nil, invalid("The provider's ID can have only lowercase letters, digits, and dashes, and at most 40 characters. Give it a name with some letters.")
	}
	issuer, err := url.Parse(p.Issuer)
	if err != nil || (issuer.Scheme != "https" && issuer.Scheme != "http") || issuer.Host == "" || issuer.User != nil || issuer.RawQuery != "" || issuer.Fragment != "" {
		return nil, invalid("The issuer must be the provider's address, such as https://acme.okta.com.")
	}
	if problem := checkClient(p.ClientID); problem != "" {
		return nil, invalid(problem)
	}
	if m.ClientSecret == "" {
		return nil, invalid("Enter the client secret the provider gave Glint.")
	}
	discover := s.Discover
	if discover == nil {
		discover = Discover
	}
	if err := discover(ctx, p.Issuer); err != nil {
		// What went wrong is the Admin's own provider, so it's safe to show.
		slog.Info("identity provider not added", "issuer", p.Issuer, "error", err)
		return nil, invalid(fmt.Sprintf("Glint couldn't read the provider's settings at %s/.well-known/openid-configuration: %v", strings.TrimSuffix(p.Issuer, "/"), err))
	}
	created, err := s.Store.Create(ctx, p, m.ClientSecret, auth.CurrentUser(ctx).ID)
	if err != nil {
		return nil, fail("add identity provider", err)
	}
	slog.Info("identity provider added", "provider", created.ID, "by", auth.CurrentUser(ctx).ID)
	return connect.NewResponse(&glintv1.CreateIdentityProviderResponse{Provider: s.toProto(created)}), nil
}

func (s *Service) UpdateIdentityProvider(ctx context.Context, req *connect.Request[glintv1.UpdateIdentityProviderRequest]) (*connect.Response[glintv1.UpdateIdentityProviderResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	m := req.Msg
	p := Provider{ID: m.Id, Name: strings.TrimSpace(m.Name), ClientID: strings.TrimSpace(m.ClientId), Enabled: m.Enabled}
	if problem := checkName(p.Name); problem != "" {
		return nil, invalid(problem)
	}
	if problem := checkClient(p.ClientID); problem != "" {
		return nil, invalid(problem)
	}
	if m.ClientSecret != nil && *m.ClientSecret == "" {
		return nil, invalid("Enter the new client secret, or leave it as it is.")
	}
	updated, err := s.Store.Update(ctx, p, m.ClientSecret)
	if err != nil {
		return nil, fail("change identity provider", err)
	}
	slog.Info("identity provider changed", "provider", updated.ID, "enabled", updated.Enabled, "by", auth.CurrentUser(ctx).ID)
	return connect.NewResponse(&glintv1.UpdateIdentityProviderResponse{Provider: s.toProto(updated)}), nil
}

func (s *Service) DeleteIdentityProvider(ctx context.Context, req *connect.Request[glintv1.DeleteIdentityProviderRequest]) (*connect.Response[glintv1.DeleteIdentityProviderResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if err := s.Store.Delete(ctx, req.Msg.Id, auth.CurrentUser(ctx).ID); err != nil {
		return nil, fail("remove identity provider", err)
	}
	slog.Info("identity provider removed", "provider", req.Msg.Id, "by", auth.CurrentUser(ctx).ID)
	return connect.NewResponse(&glintv1.DeleteIdentityProviderResponse{}), nil
}

func (s *Service) SetUpScim(ctx context.Context, req *connect.Request[glintv1.SetUpScimRequest]) (*connect.Response[glintv1.SetUpScimResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	o, err := scimOptions(req.Msg.AddsPeople, req.Msg.Role)
	if err != nil {
		return nil, err
	}
	token, p, err := s.Store.SetUpSCIM(ctx, req.Msg.Id, o)
	if err != nil {
		return nil, fail("make SCIM token", err)
	}
	// The token itself is never logged.
	slog.Info("SCIM token made", "provider", p.ID, "by", auth.CurrentUser(ctx).ID)
	return connect.NewResponse(&glintv1.SetUpScimResponse{Token: token, ScimUrl: s.SCIMURL(), Provider: s.toProto(p)}), nil
}

func (s *Service) UpdateScim(ctx context.Context, req *connect.Request[glintv1.UpdateScimRequest]) (*connect.Response[glintv1.UpdateScimResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	o, err := scimOptions(req.Msg.AddsPeople, req.Msg.Role)
	if err != nil {
		return nil, err
	}
	p, err := s.Store.UpdateSCIM(ctx, req.Msg.Id, o)
	if err != nil {
		return nil, fail("change SCIM", err)
	}
	slog.Info("SCIM changed", "provider", p.ID, "adds_people", o.AddsPeople, "role", o.Role, "by", auth.CurrentUser(ctx).ID)
	return connect.NewResponse(&glintv1.UpdateScimResponse{Provider: s.toProto(p)}), nil
}

// scimOptions reads SCIM's options from a request. With no role, people it
// adds are Viewers.
func scimOptions(addsPeople bool, r glintv1.Role) (SCIMOptions, error) {
	o := SCIMOptions{AddsPeople: addsPeople, Role: auth.RoleViewer}
	if r != glintv1.Role_ROLE_UNSPECIFIED {
		o.Role, _ = auth.RoleFromProto(r)
	}
	if err := o.check(); err != nil {
		return SCIMOptions{}, invalid("SCIM adds people as Viewers or Editors. Admins make Admins themselves, in Settings › Users.")
	}
	return o, nil
}

func (s *Service) TurnOffScim(ctx context.Context, req *connect.Request[glintv1.TurnOffScimRequest]) (*connect.Response[glintv1.TurnOffScimResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	p, err := s.Store.TurnOffSCIM(ctx, req.Msg.Id)
	if err != nil {
		return nil, fail("turn off SCIM", err)
	}
	slog.Info("SCIM turned off", "provider", p.ID, "by", auth.CurrentUser(ctx).ID)
	return connect.NewResponse(&glintv1.TurnOffScimResponse{Provider: s.toProto(p)}), nil
}

func invalid(message string) error {
	return auth.Tell(connect.CodeInvalidArgument, message)
}

func fail(action string, err error) error {
	switch {
	case errors.Is(err, ErrNotFound):
		return auth.Tell(connect.CodeNotFound, "This identity provider doesn't exist any more. Reload the page.")
	case errors.Is(err, ErrIDTaken):
		return auth.Tell(connect.CodeAlreadyExists, "Another identity provider has this name's address. Choose another name.")
	case errors.Is(err, ErrIssuerTaken):
		return auth.Tell(connect.CodeAlreadyExists, "Glint already has an identity provider with this issuer.")
	case errors.Is(err, ErrOnlyWayIn):
		return auth.Tell(connect.CodeFailedPrecondition, "This provider is your only way in to Glint. Add a passkey on your Account page first.")
	case errors.Is(err, context.Canceled):
		return auth.Tell(connect.CodeCanceled, "Cancelled.")
	}
	slog.Error("request failed", "action", action, "error", err)
	return auth.Tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}
