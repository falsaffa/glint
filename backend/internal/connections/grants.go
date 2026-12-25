package connections

import (
	"context"
	"errors"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// CanQuery says whether the user may query a connection.
func (s *Store) CanQuery(ctx context.Context, id string) (bool, error) {
	return access.CanQuery(ctx, s.pool, auth.CurrentUser(ctx), id)
}

// Queryable returns the connections the user may query, or all for an Admin.
func (s *Store) Queryable(ctx context.Context) (map[string]bool, bool, error) {
	return access.Queryable(ctx, s.pool, auth.CurrentUser(ctx))
}

// Grants returns who is granted Can query on a connection.
func (s *Store) Grants(ctx context.Context, id string) ([]access.Principal, error) {
	if _, err := s.Get(ctx, id); err != nil {
		return nil, err
	}
	return access.ConnectionGrants(ctx, s.pool, id)
}

// SetGrants replaces who is granted Can query on a connection.
func (s *Store) SetGrants(ctx context.Context, id string, list []access.Principal) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var name string
		err := tx.QueryRow(ctx, `SELECT name FROM connections WHERE id = $1 FOR UPDATE`, id).Scan(&name)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		before, err := access.ConnectionGrants(ctx, tx, id)
		if err != nil {
			return err
		}
		if err := access.SetConnectionGrants(ctx, tx, id, list); err != nil {
			return err
		}
		after, err := access.ConnectionGrants(ctx, tx, id)
		if err != nil {
			return err
		}
		return access.RecordSharing(ctx, tx, glintv1.AuditAction_AUDIT_ACTION_CONNECTION_SHARED, target(id, name), canQuery(before), canQuery(after),
			func(l access.Level) string {
				if l == access.None {
					return ""
				}
				return "Can query"
			})
	})
}

// queryable returns a connection the user may query: choose it, read its
// schema, and write SQL on it. Running saved content doesn't come here.
func (s *Service) queryable(ctx context.Context, id string) (Connection, error) {
	if err := auth.RequireQueries(ctx); err != nil {
		return Connection{}, err
	}
	conn, err := s.get(ctx, id)
	if err != nil {
		return Connection{}, err
	}
	ok, err := s.Store.CanQuery(ctx, id)
	if err != nil {
		return Connection{}, err
	}
	if !ok {
		return Connection{}, tell(connect.CodePermissionDenied, "You can't query this database. Ask an admin for Can query on it.")
	}
	return conn, nil
}

// GetConnectionGrants says who can query a connection. For admins.
func (s *Service) GetConnectionGrants(ctx context.Context, req *connect.Request[glintv1.GetConnectionGrantsRequest]) (*connect.Response[glintv1.GetConnectionGrantsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if uuid.Validate(req.Msg.ConnectionId) != nil {
		return nil, fail("get connection grants", ErrNotFound)
	}
	list, err := s.Store.Grants(ctx, req.Msg.ConnectionId)
	if err != nil {
		return nil, fail("get connection grants", err)
	}
	res := &glintv1.GetConnectionGrantsResponse{}
	for _, p := range list {
		res.Principals = append(res.Principals, PrincipalToProto(p))
	}
	return connect.NewResponse(res), nil
}

// SetConnectionGrants replaces who can query a connection. For admins.
func (s *Service) SetConnectionGrants(ctx context.Context, req *connect.Request[glintv1.SetConnectionGrantsRequest]) (*connect.Response[glintv1.SetConnectionGrantsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if uuid.Validate(req.Msg.ConnectionId) != nil {
		return nil, fail("set connection grants", ErrNotFound)
	}
	var list []access.Principal
	seen := map[string]bool{}
	for _, p := range req.Msg.Principals {
		var principal access.Principal
		switch {
		case uuid.Validate(p.GetUserId()) == nil:
			principal.UserID = p.GetUserId()
		case uuid.Validate(p.GetGroupId()) == nil:
			principal.GroupID = p.GetGroupId()
		default:
			return nil, invalid("Choose people and groups from the list.")
		}
		if seen[principal.Key()] {
			return nil, invalid("Each person and group can appear only once.")
		}
		seen[principal.Key()] = true
		list = append(list, principal)
	}
	if err := s.Store.SetGrants(ctx, req.Msg.ConnectionId, list); err != nil {
		if err == access.ErrUnknownPrincipal {
			return nil, invalid("Someone in the list isn't in Glint any more. Open the connection again.")
		}
		return nil, fail("set connection grants", err)
	}
	return connect.NewResponse(&glintv1.SetConnectionGrantsResponse{}), nil
}

// PrincipalToProto writes a user or a group for the API.
func PrincipalToProto(p access.Principal) *glintv1.Principal {
	out := &glintv1.Principal{Name: p.Name, Email: p.Email, Everyone: p.Everyone}
	if p.UserID != "" {
		out.Who = &glintv1.Principal_UserId{UserId: p.UserID}
		out.Role = auth.RoleToProto(p.Role)
	} else {
		out.Who = &glintv1.Principal_GroupId{GroupId: p.GroupID}
	}
	return out
}
