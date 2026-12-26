package auth

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"
	"unicode/utf8"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
)

// errLastWayIn means removing a way in would leave someone with none.
var errLastWayIn = errors.New("last way in")

// AccountService implements glint.v1.AccountService. Serve it behind Require.
type AccountService struct {
	Store *Store
}

func timestamp(t *time.Time) *timestamppb.Timestamp {
	if t == nil {
		return nil
	}
	return timestamppb.New(*t)
}

func (s *AccountService) ListWaysIn(ctx context.Context, _ *connect.Request[glintv1.ListWaysInRequest]) (*connect.Response[glintv1.ListWaysInResponse], error) {
	user := CurrentUser(ctx)
	res := &glintv1.ListWaysInResponse{}
	rows, err := s.Store.pool.Query(ctx, `
		SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = $1 ORDER BY created_at, id`, user.ID)
	if err != nil {
		return nil, accountFailed("list passkeys", err)
	}
	res.Passkeys, err = pgx.CollectRows(rows, scanPasskey)
	if err != nil {
		return nil, accountFailed("list passkeys", err)
	}
	rows, err = s.Store.pool.Query(ctx, `
		SELECT id, issuer, email, created_at, last_used_at FROM identities WHERE user_id = $1 ORDER BY created_at, id`, user.ID)
	if err != nil {
		return nil, accountFailed("list identities", err)
	}
	res.Identities, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (*glintv1.LinkedIdentity, error) {
		var (
			i       glintv1.LinkedIdentity
			created time.Time
			used    *time.Time
		)
		err := row.Scan(&i.Id, &i.Issuer, &i.Email, &created, &used)
		i.CreatedAt, i.LastUsedAt = timestamppb.New(created), timestamp(used)
		return &i, err
	})
	if err != nil {
		return nil, accountFailed("list identities", err)
	}
	return connect.NewResponse(res), nil
}

func scanPasskey(row pgx.CollectableRow) (*glintv1.Passkey, error) {
	var (
		p       glintv1.Passkey
		created time.Time
		used    *time.Time
	)
	err := row.Scan(&p.Id, &p.Name, &created, &used)
	p.CreatedAt, p.LastUsedAt = timestamppb.New(created), timestamp(used)
	return &p, err
}

func (s *AccountService) RenamePasskey(ctx context.Context, req *connect.Request[glintv1.RenamePasskeyRequest]) (*connect.Response[glintv1.RenamePasskeyResponse], error) {
	name := strings.TrimSpace(req.Msg.GetName())
	if name == "" || utf8.RuneCountInString(name) > 100 {
		return nil, Tell(connect.CodeInvalidArgument, "Give the passkey a name of at most 100 characters.")
	}
	if uuid.Validate(req.Msg.GetId()) != nil {
		return nil, Tell(connect.CodeNotFound, "That passkey isn't yours, or was removed.")
	}
	rows, err := s.Store.pool.Query(ctx, `
		UPDATE passkeys SET name = $3 WHERE id = $1 AND user_id = $2
		RETURNING id, name, created_at, last_used_at`, req.Msg.GetId(), CurrentUser(ctx).ID, name)
	if err != nil {
		return nil, accountFailed("rename passkey", err)
	}
	passkey, err := pgx.CollectExactlyOneRow(rows, scanPasskey)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, Tell(connect.CodeNotFound, "That passkey isn't yours, or was removed.")
	}
	if err != nil {
		return nil, accountFailed("rename passkey", err)
	}
	return connect.NewResponse(&glintv1.RenamePasskeyResponse{Passkey: passkey}), nil
}

func (s *AccountService) RemovePasskey(ctx context.Context, req *connect.Request[glintv1.RemovePasskeyRequest]) (*connect.Response[glintv1.RemovePasskeyResponse], error) {
	if err := s.Store.removeWayIn(ctx, CurrentUser(ctx).ID, "passkeys", req.Msg.GetId()); err != nil {
		return nil, wayInFailed("remove passkey", "That passkey isn't yours, or was removed.", err)
	}
	return connect.NewResponse(&glintv1.RemovePasskeyResponse{}), nil
}

func (s *AccountService) UnlinkIdentity(ctx context.Context, req *connect.Request[glintv1.UnlinkIdentityRequest]) (*connect.Response[glintv1.UnlinkIdentityResponse], error) {
	if err := s.Store.removeWayIn(ctx, CurrentUser(ctx).ID, "identities", req.Msg.GetId()); err != nil {
		return nil, wayInFailed("unlink identity", "That account isn't linked to you any more.", err)
	}
	return connect.NewResponse(&glintv1.UnlinkIdentityResponse{}), nil
}

// removeWayIn deletes one of the user's passkeys or identities, from table,
// unless it's their last way in. It returns pgx.ErrNoRows if it isn't theirs.
func (s *Store) removeWayIn(ctx context.Context, userID, table, id string) error {
	if uuid.Validate(id) != nil {
		return pgx.ErrNoRows
	}
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Two removals at once mustn't each leave the other as the last.
		if _, err := tx.Exec(ctx, `SELECT FROM users WHERE id = $1 FOR UPDATE`, userID); err != nil {
			return err
		}
		// A passkey's name, or an identity's provider.
		column, event := "name", audit.Event{Action: glintv1.AuditAction_AUDIT_ACTION_PASSKEY_REMOVED}
		if table == "identities" {
			column, event.Action = "issuer", glintv1.AuditAction_AUDIT_ACTION_IDENTITY_UNLINKED
		}
		var which string
		err := tx.QueryRow(ctx, `DELETE FROM `+table+` WHERE id = $1 AND user_id = $2 RETURNING `+column, id, userID).Scan(&which)
		if err != nil {
			return err
		}
		if table == "identities" {
			name, err := providerName(ctx, tx, which)
			if err != nil {
				return err
			}
			event.Target = audit.Target{Kind: audit.Provider, ID: which, Name: name}
		} else {
			event.Detail = which
		}
		var left bool
		err = tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT FROM passkeys WHERE user_id = $1) OR EXISTS (SELECT FROM identities WHERE user_id = $1)`,
			userID).Scan(&left)
		if err != nil {
			return err
		}
		if !left {
			return errLastWayIn
		}
		return recordAsUser(ctx, tx, userID, event)
	})
}

func wayInFailed(what, missing string, err error) error {
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return Tell(connect.CodeNotFound, missing)
	case errors.Is(err, errLastWayIn):
		return Tell(connect.CodeFailedPrecondition, "It's your only way to sign in. Add another one first.")
	}
	return accountFailed(what, err)
}

func accountFailed(what string, err error) error {
	slog.Error("account change failed", "action", what, "error", err)
	return Tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}
