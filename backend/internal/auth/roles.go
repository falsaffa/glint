package auth

import (
	"context"
	"errors"
	"strings"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// Role is the most a user can ever do.
type Role string

const (
	RoleAdmin  Role = "admin"
	RoleEditor Role = "editor"
	RoleViewer Role = "viewer"
)

// Valid reports whether r is one of the roles.
func (r Role) Valid() bool {
	return r == RoleAdmin || r == RoleEditor || r == RoleViewer
}

// WithArticle names the role in a sentence, such as "an Editor".
func (r Role) WithArticle() string {
	switch r {
	case RoleAdmin:
		return "an Admin"
	case RoleEditor:
		return "an Editor"
	}
	return "a Viewer"
}

// Label is the role on its own, such as "Editor".
func (r Role) Label() string {
	_, name, _ := strings.Cut(r.WithArticle(), " ")
	return name
}

// RequireAdmin refuses anyone but an Admin. Services call it first in methods
// that only admins may use.
func RequireAdmin(ctx context.Context) error {
	if CurrentUser(ctx).Role != RoleAdmin {
		return Tell(connect.CodePermissionDenied, "Only admins can do this.")
	}
	return nil
}

// RequireQueries refuses Viewers, who see saved charts and dashboards but
// never write SQL or read a database's schema.
func RequireQueries(ctx context.Context) error {
	if CurrentUser(ctx).Role == RoleViewer {
		return Tell(connect.CodePermissionDenied, "Viewers can't write queries. Ask an admin for the Editor role.")
	}
	return nil
}

// Tell makes an error whose message is shown to the user as it is.
func Tell(code connect.Code, message string) error {
	return connect.NewError(code, errors.New(message))
}

var roleProtos = map[Role]glintv1.Role{
	RoleAdmin:  glintv1.Role_ROLE_ADMIN,
	RoleEditor: glintv1.Role_ROLE_EDITOR,
	RoleViewer: glintv1.Role_ROLE_VIEWER,
}

// RoleToProto is the API's name for a role.
func RoleToProto(r Role) glintv1.Role {
	return roleProtos[r]
}

// RoleFromProto reads a role from a request. It reports false for none.
func RoleFromProto(r glintv1.Role) (Role, bool) {
	for role, value := range roleProtos {
		if value == r {
			return role, true
		}
	}
	return "", false
}
