package settings

import (
	"context"
	"fmt"
	"log/slog"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// MCPEnabled reports whether AI apps can use Glint. It's read on each of their
// requests, so turning it off cuts off those already connected.
func (s *Store) MCPEnabled(ctx context.Context) (bool, error) {
	var on bool
	if err := s.pool.QueryRow(ctx, `SELECT mcp_enabled FROM settings`).Scan(&on); err != nil {
		return false, fmt.Errorf("read AI settings: %w", err)
	}
	return on, nil
}

func (s *Store) SetMCPEnabled(ctx context.Context, on bool) error {
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var before bool
		if err := tx.QueryRow(ctx, `SELECT mcp_enabled FROM settings FOR UPDATE`).Scan(&before); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE settings SET mcp_enabled = $1`, on); err != nil {
			return err
		}
		return settingsChanged(ctx, tx, "AI", audit.Change{What: "AI apps can use Glint", Before: onOff(before), After: onOff(on)})
	})
	if err != nil {
		return fmt.Errorf("save AI settings: %w", err)
	}
	return nil
}

func (s *Service) GetAiSettings(ctx context.Context, _ *connect.Request[glintv1.GetAiSettingsRequest]) (*connect.Response[glintv1.GetAiSettingsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	on, err := s.Store.MCPEnabled(ctx)
	if err != nil {
		return nil, fail("get AI settings", err)
	}
	return connect.NewResponse(&glintv1.GetAiSettingsResponse{Settings: &glintv1.AiSettings{McpEnabled: on}}), nil
}

func (s *Service) UpdateAiSettings(ctx context.Context, req *connect.Request[glintv1.UpdateAiSettingsRequest]) (*connect.Response[glintv1.UpdateAiSettingsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if req.Msg.Settings == nil {
		return nil, invalid("Choose whether AI apps can use Glint.")
	}
	on := req.Msg.Settings.McpEnabled
	if err := s.Store.SetMCPEnabled(ctx, on); err != nil {
		return nil, fail("save AI settings", err)
	}
	slog.Info("AI apps switched", "enabled", on, "by", auth.CurrentUser(ctx).ID)
	return connect.NewResponse(&glintv1.UpdateAiSettingsResponse{Settings: &glintv1.AiSettings{McpEnabled: on}}), nil
}
