package settings

import (
	"context"
	"log/slog"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/chartcolors"
)

// UpdateChartColors sets the colors that ChartService.GetChartColors returns.
func (s *Service) UpdateChartColors(ctx context.Context, req *connect.Request[glintv1.UpdateChartColorsRequest]) (*connect.Response[glintv1.UpdateChartColorsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	colors, problem := chartcolors.FromProto(req.Msg.Colors)
	if problem != "" {
		return nil, invalid(problem)
	}
	if err := chartcolors.Save(ctx, s.Store.pool, colors); err != nil {
		return nil, fail("save chart colors", err)
	}
	slog.Info("chart colors changed", "by", auth.CurrentUser(ctx).ID)
	return connect.NewResponse(&glintv1.UpdateChartColorsResponse{Colors: colors.ToProto()}), nil
}
