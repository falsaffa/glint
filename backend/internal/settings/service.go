// Package settings is Glint's administration: its own settings, its users, and
// the invitations that bring people in.
package settings

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net/mail"
	"net/url"
	"strings"
	"time"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/email"
	"github.com/falsaffa/glint/backend/internal/pocketid"
)

// InvitationDuration is how long an invitation's link works.
const InvitationDuration = 7 * 24 * time.Hour

// Provider is the sign-in provider whose users Glint invites.
const Provider = "pocketid"

// PocketID is the part of PocketID's admin API that invitations use.
type PocketID interface {
	FindByEmail(ctx context.Context, email string) (pocketid.User, bool, error)
	Create(ctx context.Context, name, email string) (pocketid.User, error)
	HasPasskey(ctx context.Context, userID string) (bool, error)
	LoginCode(ctx context.Context, userID string) (string, error)
	Delete(ctx context.Context, userID string) error
}

// Service implements glint.v1.SettingsService, for admins only. It also opens
// invitation links, for auth.
type Service struct {
	Store *Store
	// PocketID is nil when Glint has no API key for it, and can't invite.
	PocketID PocketID
	// Email is nil when Glint sends no email.
	Email email.Sender
	// BaseURL is the address people open Glint at.
	BaseURL *url.URL
	// SignInLinks makes sign-in links.
	SignInLinks SignInLinks
}

// SignInLinks makes links that let someone add a way to sign in.
type SignInLinks interface {
	CreateSignInLink(ctx context.Context, userID, createdBy string) (string, error)
}

var topLevel = map[string]glintv1.TopLevelFolders{
	TopLevelEditors: glintv1.TopLevelFolders_TOP_LEVEL_FOLDERS_EDITORS,
	TopLevelAdmins:  glintv1.TopLevelFolders_TOP_LEVEL_FOLDERS_ADMINS,
}

func generalToProto(g General) *glintv1.General {
	return &glintv1.General{TopLevelFolders: topLevel[g.TopLevelFolders]}
}

func refsToProto(refs []GroupRef) []*glintv1.GroupRef {
	out := make([]*glintv1.GroupRef, len(refs))
	for i, r := range refs {
		out[i] = &glintv1.GroupRef{Id: r.ID, Name: r.Name}
	}
	return out
}

func accountToProto(a Account) *glintv1.Account {
	return &glintv1.Account{
		Id: a.ID, Name: a.Name, Email: a.Email, Role: auth.RoleToProto(a.Role),
		LastSignInAt: timestamppb.New(a.LastSignIn), Deactivated: a.Deactivated, Groups: refsToProto(a.Groups),
		Passkeys: a.Passkeys, Identities: a.Identities,
	}
}

func invitationToProto(i Invitation) *glintv1.Invitation {
	return &glintv1.Invitation{
		Id: i.ID, Name: i.Name, Email: i.Email, Role: auth.RoleToProto(i.Role),
		CreatedAt: timestamppb.New(i.CreatedAt), ExpiresAt: timestamppb.New(i.ExpiresAt), InvitedBy: i.InvitedBy,
		Groups: refsToProto(i.Groups),
	}
}

func groupToProto(g Group) *glintv1.Group {
	return &glintv1.Group{Id: g.ID, Name: g.Name, Everyone: g.Everyone, MemberCount: uint32(g.MemberCount)}
}

// fail turns an error into one that is safe to show. Unexpected errors are
// logged and replaced.
func fail(action string, err error) error {
	var already *connect.Error
	switch {
	case errors.As(err, &already):
		return already
	case errors.Is(err, ErrNotFound):
		return auth.Tell(connect.CodeNotFound, "This doesn't exist any more. Reload the page.")
	case errors.Is(err, ErrLastAdmin):
		return auth.Tell(connect.CodeFailedPrecondition, "Glint needs at least one Admin. Make someone else an Admin first.")
	case errors.Is(err, ErrInvited):
		return auth.Tell(connect.CodeAlreadyExists, "This email already has an invitation. Resend it instead.")
	case errors.Is(err, ErrHasAccount):
		return auth.Tell(connect.CodeAlreadyExists, "Someone with this email already uses Glint.")
	case errors.Is(err, ErrGroupNameTaken):
		return auth.Tell(connect.CodeAlreadyExists, "Another group already has this name.")
	case errors.Is(err, ErrEveryone):
		return auth.Tell(connect.CodeFailedPrecondition, "Everyone is built in: every user is in it, and it can't be changed.")
	case errors.Is(err, context.Canceled):
		return auth.Tell(connect.CodeCanceled, "Cancelled.")
	}
	slog.Error("request failed", "action", action, "error", err)
	var refused *pocketid.Error
	if errors.As(err, &refused) {
		return auth.Tell(connect.CodeUnavailable, "PocketID refused the request. Check that Glint's PocketID API key can manage users.")
	}
	return auth.Tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}

func invalid(message string) error {
	return auth.Tell(connect.CodeInvalidArgument, message)
}

// role reads a role from a request.
func role(r glintv1.Role) (auth.Role, error) {
	role, ok := auth.RoleFromProto(r)
	if !ok {
		return "", invalid("Choose a role.")
	}
	return role, nil
}

// id checks an ID from a request. A malformed one is as good as unknown.
func id(value string) (string, error) {
	if uuid.Validate(value) != nil {
		return "", ErrNotFound
	}
	return value, nil
}

// ids checks a list of IDs from a request.
func ids(values []string) ([]string, error) {
	out := make([]string, 0, len(values))
	for _, v := range values {
		if _, err := id(v); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, nil
}

func (s *Service) GetGeneral(ctx context.Context, _ *connect.Request[glintv1.GetGeneralRequest]) (*connect.Response[glintv1.GetGeneralResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	g, err := s.Store.General(ctx)
	if err != nil {
		return nil, fail("get settings", err)
	}
	return connect.NewResponse(&glintv1.GetGeneralResponse{General: generalToProto(g)}), nil
}

func (s *Service) UpdateGeneral(ctx context.Context, req *connect.Request[glintv1.UpdateGeneralRequest]) (*connect.Response[glintv1.UpdateGeneralResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	var g General
	for name, value := range topLevel {
		if value == req.Msg.GetGeneral().GetTopLevelFolders() {
			g.TopLevelFolders = name
		}
	}
	if g.TopLevelFolders == "" {
		return nil, invalid("Choose who can create folders at the top level.")
	}
	if err := s.Store.SetGeneral(ctx, g); err != nil {
		return nil, fail("save settings", err)
	}
	return connect.NewResponse(&glintv1.UpdateGeneralResponse{General: generalToProto(g)}), nil
}

func (s *Service) ListUsers(ctx context.Context, _ *connect.Request[glintv1.ListUsersRequest]) (*connect.Response[glintv1.ListUsersResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	accounts, err := s.Store.Accounts(ctx)
	if err != nil {
		return nil, fail("list users", err)
	}
	invitations, err := s.Store.Invitations(ctx)
	if err != nil {
		return nil, fail("list invitations", err)
	}
	res := &glintv1.ListUsersResponse{EmailConfigured: s.Email != nil, InvitationsConfigured: s.PocketID != nil}
	for _, a := range accounts {
		res.Users = append(res.Users, accountToProto(a))
	}
	for _, i := range invitations {
		res.Invitations = append(res.Invitations, invitationToProto(i))
	}
	return connect.NewResponse(res), nil
}

func (s *Service) UpdateUser(ctx context.Context, req *connect.Request[glintv1.UpdateUserRequest]) (*connect.Response[glintv1.UpdateUserResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	r, err := role(req.Msg.GetRole())
	if err != nil {
		return nil, err
	}
	userID, err := id(req.Msg.GetId())
	if err != nil {
		return nil, fail("change user", err)
	}
	a, err := s.Store.SetRole(ctx, userID, r)
	if err != nil {
		return nil, fail("change user", err)
	}
	return connect.NewResponse(&glintv1.UpdateUserResponse{User: accountToProto(a)}), nil
}

func (s *Service) DeactivateUser(ctx context.Context, req *connect.Request[glintv1.DeactivateUserRequest]) (*connect.Response[glintv1.DeactivateUserResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	userID, err := id(req.Msg.GetId())
	if err != nil {
		return nil, fail("deactivate user", err)
	}
	a, err := s.Store.Deactivate(ctx, userID)
	if err != nil {
		return nil, fail("deactivate user", err)
	}
	return connect.NewResponse(&glintv1.DeactivateUserResponse{User: accountToProto(a)}), nil
}

func (s *Service) ReactivateUser(ctx context.Context, req *connect.Request[glintv1.ReactivateUserRequest]) (*connect.Response[glintv1.ReactivateUserResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	userID, err := id(req.Msg.GetId())
	if err != nil {
		return nil, fail("reactivate user", err)
	}
	a, err := s.Store.Reactivate(ctx, userID)
	if err != nil {
		return nil, fail("reactivate user", err)
	}
	return connect.NewResponse(&glintv1.ReactivateUserResponse{User: accountToProto(a)}), nil
}

// newToken makes a token for an invitation's link, and the hash that's stored.
func newToken() (string, []byte) {
	random := make([]byte, 32)
	rand.Read(random)
	token := base64.RawURLEncoding.EncodeToString(random)
	return token, hashToken(token)
}

func hashToken(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func (s *Service) link(token string) string {
	return s.BaseURL.JoinPath("invite", token).String()
}

func (s *Service) requirePocketID() error {
	if s.PocketID == nil {
		return auth.Tell(connect.CodeFailedPrecondition, "Glint can't invite anyone until GLINT_POCKETID_API_KEY is set.")
	}
	return nil
}

func (s *Service) CreateInvitation(ctx context.Context, req *connect.Request[glintv1.CreateInvitationRequest]) (*connect.Response[glintv1.CreateInvitationResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(req.Msg.GetName())
	if name == "" || len([]rune(name)) > 100 {
		return nil, invalid("Enter a name of up to 100 characters.")
	}
	address := strings.TrimSpace(req.Msg.GetEmail())
	if parsed, err := mail.ParseAddress(address); err != nil || parsed.Address != address || len(address) > 254 {
		return nil, invalid("Enter an email address, such as ada@example.com.")
	}
	r, err := role(req.Msg.GetRole())
	if err != nil {
		return nil, err
	}
	groupIDs, err := ids(req.Msg.GetGroupIds())
	if err != nil {
		return nil, fail("invite", err)
	}
	if err := s.requirePocketID(); err != nil {
		return nil, err
	}
	invitation, token, err := s.invite(ctx, name, address, r, groupIDs)
	if err != nil {
		return nil, fail("invite", err)
	}
	res := &glintv1.CreateInvitationResponse{Invitation: invitationToProto(invitation), Link: s.link(token)}
	if s.Email != nil {
		if err := s.sendInvitation(ctx, invitation, token); err != nil {
			slog.Error("sending an invitation failed", "error", err)
			res.EmailError = "Glint couldn't send the email. Copy the link and send it another way."
		} else {
			res.Emailed = true
		}
	}
	return connect.NewResponse(res), nil
}

// invite sets up the person's PocketID account, if they have none, and saves
// the invitation.
func (s *Service) invite(ctx context.Context, name, address string, r auth.Role, groupIDs []string) (Invitation, string, error) {
	if invited, err := s.Store.IsInvited(ctx, address); err != nil {
		return Invitation{}, "", err
	} else if invited {
		return Invitation{}, "", ErrInvited
	}
	if exists, err := s.Store.HasAccount(ctx, address, "", ""); err != nil {
		return Invitation{}, "", err
	} else if exists {
		return Invitation{}, "", ErrHasAccount
	}

	user, found, err := s.PocketID.FindByEmail(ctx, address)
	if err != nil {
		return Invitation{}, "", err
	}
	if found {
		// Their PocketID account may already be a Glint user's under another email.
		if exists, err := s.Store.HasAccount(ctx, "", Provider, user.ID); err != nil {
			return Invitation{}, "", err
		} else if exists {
			return Invitation{}, "", ErrHasAccount
		}
	} else {
		user, err = s.PocketID.Create(ctx, name, address)
		if err != nil {
			return Invitation{}, "", err
		}
	}

	token, tokenHash := newToken()
	invitation, err := s.Store.CreateInvitation(ctx, Invitation{
		Name: name, Email: address, Role: r, Provider: Provider, Subject: user.ID, SubjectCreated: !found,
	}, groupIDs, auth.CurrentUser(ctx).ID, tokenHash, time.Now().Add(InvitationDuration))
	if err != nil && !found {
		// Don't leave behind a PocketID account no invitation points to.
		if cleanup := s.PocketID.Delete(context.WithoutCancel(ctx), user.ID); cleanup != nil {
			slog.Error("deleting an unused PocketID user failed", "error", cleanup)
		}
	}
	return invitation, token, err
}

func (s *Service) UpdateInvitation(ctx context.Context, req *connect.Request[glintv1.UpdateInvitationRequest]) (*connect.Response[glintv1.UpdateInvitationResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	r, err := role(req.Msg.GetRole())
	if err != nil {
		return nil, err
	}
	invitationID, err := id(req.Msg.GetId())
	if err != nil {
		return nil, fail("change invitation", err)
	}
	groupIDs, err := ids(req.Msg.GetGroupIds())
	if err != nil {
		return nil, fail("change invitation", err)
	}
	invitation, err := s.Store.UpdateInvitation(ctx, invitationID, r, groupIDs)
	if err != nil {
		return nil, fail("change invitation", err)
	}
	return connect.NewResponse(&glintv1.UpdateInvitationResponse{Invitation: invitationToProto(invitation)}), nil
}

func (s *Service) ResendInvitation(ctx context.Context, req *connect.Request[glintv1.ResendInvitationRequest]) (*connect.Response[glintv1.ResendInvitationResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if s.Email == nil {
		return nil, auth.Tell(connect.CodeFailedPrecondition, "Email isn't set up, so Glint can't send it. Copy the link instead.")
	}
	invitationID, err := id(req.Msg.GetId())
	if err != nil {
		return nil, fail("resend invitation", err)
	}
	token, tokenHash := newToken()
	invitation, err := s.Store.RenewInvitation(ctx, invitationID, tokenHash, time.Now().Add(InvitationDuration))
	if err != nil {
		return nil, fail("resend invitation", err)
	}
	if err := s.sendInvitation(ctx, invitation, token); err != nil {
		slog.Error("sending an invitation failed", "error", err)
		return nil, auth.Tell(connect.CodeUnavailable, "Glint couldn't send the email. Copy the link and send it another way.")
	}
	return connect.NewResponse(&glintv1.ResendInvitationResponse{Invitation: invitationToProto(invitation)}), nil
}

func (s *Service) CreateInvitationLink(ctx context.Context, req *connect.Request[glintv1.CreateInvitationLinkRequest]) (*connect.Response[glintv1.CreateInvitationLinkResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	invitationID, err := id(req.Msg.GetId())
	if err != nil {
		return nil, fail("make invitation link", err)
	}
	token, tokenHash := newToken()
	invitation, err := s.Store.RenewInvitation(ctx, invitationID, tokenHash, time.Now().Add(InvitationDuration))
	if err != nil {
		return nil, fail("make invitation link", err)
	}
	return connect.NewResponse(&glintv1.CreateInvitationLinkResponse{Invitation: invitationToProto(invitation), Link: s.link(token)}), nil
}

func (s *Service) RevokeInvitation(ctx context.Context, req *connect.Request[glintv1.RevokeInvitationRequest]) (*connect.Response[glintv1.RevokeInvitationResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	invitationID, err := id(req.Msg.GetId())
	if err != nil {
		return nil, fail("revoke invitation", err)
	}
	invitation, err := s.Store.Invitation(ctx, invitationID)
	if err != nil {
		return nil, fail("revoke invitation", err)
	}
	if err := s.Store.DeleteInvitation(ctx, invitation.ID); err != nil {
		return nil, fail("revoke invitation", err)
	}
	if invitation.SubjectCreated && s.PocketID != nil {
		s.deleteUnusedPocketIDUser(ctx, invitation)
	}
	return connect.NewResponse(&glintv1.RevokeInvitationResponse{}), nil
}

// deleteUnusedPocketIDUser deletes the PocketID user Glint made for an
// invitation, unless they've signed in, since they may use other apps now.
// Failing leaves an unused PocketID account, so it's only logged.
func (s *Service) deleteUnusedPocketIDUser(ctx context.Context, i Invitation) {
	ctx = context.WithoutCancel(ctx)
	if elsewhere, err := s.Store.SubjectInvitedElsewhere(ctx, i); err != nil || elsewhere {
		return
	}
	if exists, err := s.Store.HasAccount(ctx, "", i.Provider, i.Subject); err != nil || exists {
		return
	}
	signedIn, err := s.PocketID.HasPasskey(ctx, i.Subject)
	if err != nil {
		slog.Error("checking a revoked invitation's PocketID user failed", "error", err)
		return
	}
	if signedIn {
		return
	}
	if err := s.PocketID.Delete(ctx, i.Subject); err != nil {
		slog.Error("deleting a revoked invitation's PocketID user failed", "error", err)
	}
}

// Open checks an invitation link's token for auth. Someone Glint made a
// PocketID account for, who hasn't added a passkey yet, gets a login code.
func (s *Service) Open(ctx context.Context, token string) (string, error) {
	if token == "" || len(token) > 100 {
		return "", auth.ErrInviteUnknown
	}
	invitation, err := s.Store.InvitationByToken(ctx, hashToken(token))
	switch {
	case errors.Is(err, ErrNotFound):
		return "", auth.ErrInviteUnknown
	case err != nil:
		return "", err
	case invitation.UsedAt != nil:
		return "", auth.ErrInviteUsed
	case !invitation.ExpiresAt.After(time.Now()):
		return "", auth.ErrInviteExpired
	case !invitation.SubjectCreated || s.PocketID == nil:
		return "", nil
	}
	hasPasskey, err := s.PocketID.HasPasskey(ctx, invitation.Subject)
	if err != nil {
		return "", fmt.Errorf("check passkeys: %w", err)
	}
	if hasPasskey {
		return "", nil
	}
	code, err := s.PocketID.LoginCode(ctx, invitation.Subject)
	if err != nil {
		return "", fmt.Errorf("make login code: %w", err)
	}
	return code, nil
}

func (s *Service) CreateSignInLink(ctx context.Context, req *connect.Request[glintv1.CreateSignInLinkRequest]) (*connect.Response[glintv1.CreateSignInLinkResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	userID, err := id(req.Msg.GetUserId())
	if err != nil {
		return nil, fail("make sign-in link", err)
	}
	account, err := s.Store.Account(ctx, userID)
	if err != nil {
		return nil, fail("make sign-in link", err)
	}
	if account.Deactivated {
		return nil, auth.Tell(connect.CodeFailedPrecondition, "Reactivate them first. A deactivated person can't sign in.")
	}
	token, err := s.SignInLinks.CreateSignInLink(ctx, account.ID, auth.CurrentUser(ctx).ID)
	if err != nil {
		return nil, fail("make sign-in link", err)
	}
	res := &glintv1.CreateSignInLinkResponse{Link: s.SignInLinkURL(token)}
	if s.Email != nil {
		to := mail.Address{Name: account.Name, Address: account.Email}
		if err := s.SendSignInLink(ctx, to, auth.CurrentUser(ctx).Name, res.Link); err != nil {
			slog.Error("sending a sign-in link failed", "error", err)
		} else {
			res.Emailed = true
		}
	}
	return connect.NewResponse(res), nil
}

// SignInLinkURL is the address of the sign-in link with this token.
func (s *Service) SignInLinkURL(token string) string {
	return s.BaseURL.JoinPath("sign-in-link", token).String()
}
