package settings

import (
	"context"
	"log/slog"
	"slices"
	"strings"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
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
	err := pgx.BeginFunc(ctx, s.Store.pool, func(tx pgx.Tx) error {
		before, err := chartcolors.Get(ctx, tx)
		if err != nil {
			return err
		}
		if err := chartcolors.Save(ctx, tx, colors); err != nil {
			return err
		}
		return settingsChanged(ctx, tx, "Chart colors", colorChanges(before, colors)...)
	})
	if err != nil {
		return nil, fail("save chart colors", err)
	}
	slog.Info("chart colors changed", "by", auth.CurrentUser(ctx).ID)
	return connect.NewResponse(&glintv1.UpdateChartColorsResponse{Colors: colors.ToProto()}), nil
}

// colorChanges is how the audit log writes a change to the colors.
func colorChanges(before, after chartcolors.Colors) []audit.Change {
	own := func(color string) string {
		if color == "" {
			return "Glint's own"
		}
		return color
	}
	palette := func(s chartcolors.Set) string {
		if !slices.ContainsFunc(s.Palette, func(c string) bool { return c != "" }) {
			return own("")
		}
		out := make([]string, len(s.Palette))
		for i, c := range s.Palette {
			out[i] = own(c)
		}
		return strings.Join(out, ", ")
	}
	changes := func(mode string, before, after chartcolors.Set) []audit.Change {
		return []audit.Change{
			{What: mode + " colors", Before: palette(before), After: palette(after)},
			{What: mode + " positive color", Before: own(before.Positive), After: own(after.Positive)},
			{What: mode + " negative color", Before: own(before.Negative), After: own(after.Negative)},
		}
	}
	out := changes("Light mode", before.Light, after.Light)
	switch {
	case before.Dark != nil && after.Dark != nil:
		return append(out, changes("Dark mode", *before.Dark, *after.Dark)...)
	case after.Dark != nil:
		return append(out, audit.Change{What: "Dark mode", Before: "Adjusted from light mode", After: "Its own colors"})
	case before.Dark != nil:
		return append(out, audit.Change{What: "Dark mode", Before: "Its own colors", After: "Adjusted from light mode"})
	}
	return out
}
