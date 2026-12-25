package auth

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// SessionService implements glint.v1.SessionService. Serve it behind Require.
type SessionService struct {
	Auth *Auth
}

func (s *SessionService) GetCurrentUser(ctx context.Context, _ *connect.Request[glintv1.GetCurrentUserRequest]) (*connect.Response[glintv1.GetCurrentUserResponse], error) {
	user := CurrentUser(ctx)
	return connect.NewResponse(&glintv1.GetCurrentUserResponse{
		User: &glintv1.User{Id: user.ID, Email: user.Email, Name: user.Name, Role: RoleToProto(user.Role)},
	}), nil
}

func (s *SessionService) SignOut(ctx context.Context, req *connect.Request[glintv1.SignOutRequest]) (*connect.Response[glintv1.SignOutResponse], error) {
	c, err := (&http.Request{Header: req.Header()}).Cookie(s.Auth.cookieName(sessionCookie))
	if err != nil {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("sign in to continue"))
	}
	if err := s.Auth.store.SignOut(ctx, c.Value); err != nil {
		slog.Error("sign-out failed", "error", err)
		return nil, connect.NewError(connect.CodeInternal, errors.New("couldn't sign you out"))
	}
	res := connect.NewResponse(&glintv1.SignOutResponse{})
	res.Header().Add("Set-Cookie", s.Auth.cookie(sessionCookie, "", -1).String())
	return res, nil
}
