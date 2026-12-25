// Package chartcolors keeps the organization's chart colors: admins set them,
// and everyone's charts use them.
package chartcolors

import (
	"context"
	"fmt"
	"regexp"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

const (
	// PaletteSize is how many colors Glint's own palette has, and the fewest an
	// organization's can. It must match the website's paletteSize, in
	// website/src/charts/resolve.ts.
	PaletteSize = 8
	// MaxPaletteSize is the most colors a palette can have: as many as the
	// website's maxSeries, since no chart draws more series than that.
	MaxPaletteSize = 50
)

// Set is the colors for one mode, each as #rrggbb, or empty for Glint's own.
// It's stored as JSON.
type Set struct {
	Palette []string `json:"palette"`
	// Positive and Negative are for good and bad values.
	Positive string `json:"positive"`
	Negative string `json:"negative"`
}

// Colors is the organization's chart colors.
type Colors struct {
	Light Set
	// Dark is nil when Glint adjusts the light colors for dark mode.
	Dark *Set
}

// Get returns the organization's colors, which are all empty until an admin sets some.
func Get(ctx context.Context, db interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}) (Colors, error) {
	var light, dark *Set
	if err := db.QueryRow(ctx, `SELECT chart_colors_light, chart_colors_dark FROM settings`).Scan(&light, &dark); err != nil {
		return Colors{}, fmt.Errorf("read chart colors: %w", err)
	}
	if light == nil {
		light = &Set{Palette: make([]string, PaletteSize)}
	}
	return Colors{Light: *light, Dark: dark}, nil
}

// Save replaces the organization's colors.
func Save(ctx context.Context, db interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}, c Colors) error {
	if _, err := db.Exec(ctx, `UPDATE settings SET chart_colors_light = $1, chart_colors_dark = $2`, c.Light, c.Dark); err != nil {
		return fmt.Errorf("save chart colors: %w", err)
	}
	return nil
}

func (s Set) toProto() *glintv1.ChartColorSet {
	return &glintv1.ChartColorSet{Palette: s.Palette, Positive: s.Positive, Negative: s.Negative}
}

// ToProto writes the colors for the API.
func (c Colors) ToProto() *glintv1.ChartColors {
	out := &glintv1.ChartColors{Light: c.Light.toProto()}
	if c.Dark != nil {
		out.Dark = c.Dark.toProto()
	}
	return out
}

var hex = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

func setFromProto(p *glintv1.ChartColorSet) (Set, string) {
	if n := len(p.GetPalette()); n < PaletteSize || n > MaxPaletteSize {
		return Set{}, fmt.Sprintf("Send from %d to %d chart colors, leaving those that stay Glint's empty.", PaletteSize, MaxPaletteSize)
	}
	for i, color := range p.Palette[PaletteSize:] {
		if color == "" {
			return Set{}, fmt.Sprintf("Choose color %d, or remove it. Glint has only %d of its own.", PaletteSize+i+1, PaletteSize)
		}
	}
	s := Set{Palette: p.Palette, Positive: p.Positive, Negative: p.Negative}
	for _, color := range append([]string{s.Positive, s.Negative}, s.Palette...) {
		if color != "" && !hex.MatchString(color) {
			return Set{}, fmt.Sprintf("%q isn't a color. Use hex, such as #12355b.", color)
		}
	}
	return s, ""
}

// FromProto reads colors from a request. If they can't be used, it returns
// what's wrong, to tell the user.
func FromProto(p *glintv1.ChartColors) (c Colors, problem string) {
	if c.Light, problem = setFromProto(p.GetLight()); problem != "" {
		return Colors{}, problem
	}
	if p.Dark != nil {
		dark, problem := setFromProto(p.Dark)
		if problem != "" {
			return Colors{}, problem
		}
		if len(dark.Palette) != len(c.Light.Palette) {
			return Colors{}, "Light and dark mode need the same number of chart colors."
		}
		c.Dark = &dark
	}
	return c, ""
}
