package settings_test

import (
	"slices"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
)

func TestChartColors(t *testing.T) {
	f := newFixture(t)
	reader := &charts.Service{Store: charts.NewStore(f.pool, nil)}
	viewer := f.add(t, "vic", auth.RoleViewer)
	get := func() *glintv1.ChartColors {
		t.Helper()
		// Everyone reads them, since everyone sees charts.
		res, err := reader.GetChartColors(viewer, connect.NewRequest(&glintv1.GetChartColorsRequest{}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg.Colors
	}
	set := func(colors *glintv1.ChartColors) error {
		_, err := f.UpdateChartColors(f.admin, connect.NewRequest(&glintv1.UpdateChartColorsRequest{Colors: colors}))
		return err
	}
	palette := func(colors ...string) *glintv1.ChartColorSet {
		return &glintv1.ChartColorSet{Palette: append(colors, make([]string, 8-len(colors))...)}
	}

	// longer is a palette with colors added after Glint's 8.
	longer := func(color string, n int) *glintv1.ChartColorSet {
		return &glintv1.ChartColorSet{Palette: append(make([]string, 8), slices.Repeat([]string{color}, n-8)...)}
	}

	glints := &glintv1.ChartColors{Light: palette()}
	if got := get(); !proto.Equal(got, glints) {
		t.Fatalf("at first: %v", got)
	}

	// One set, that Glint adjusts, then one for each mode, then back.
	for _, want := range []*glintv1.ChartColors{
		{Light: palette("#12355b", "", "#AABBCC")},
		{Light: palette("#12355b"), Dark: palette("#88aacc")},
		{Light: palette("#12355b"), Dark: palette()},
		{
			Light: &glintv1.ChartColorSet{Palette: palette().Palette, Positive: "#1971c2", Negative: "#e8590c"},
			Dark:  &glintv1.ChartColorSet{Palette: palette().Palette, Negative: "#ff922b"},
		},
		{Light: longer("#112233", 9)},
		{Light: longer("#112233", 50), Dark: longer("#ddeeff", 50)},
		glints,
	} {
		if err := set(want); err != nil {
			t.Fatal(err)
		}
		if got := get(); !proto.Equal(got, want) {
			t.Errorf("got %v, want %v", got, want)
		}
	}

	kept := &glintv1.ChartColors{Light: palette("#12355b")}
	if err := set(kept); err != nil {
		t.Fatal(err)
	}
	short := &glintv1.ChartColorSet{Palette: slices.Repeat([]string{""}, 7)}
	for name, bad := range map[string]*glintv1.ChartColors{
		"nothing":         nil,
		"no light":        {Dark: palette()},
		"seven":           {Light: short},
		"seven dark":      {Light: palette(), Dark: short},
		"too many":        {Light: longer("#112233", 51)},
		"an empty ninth":  {Light: longer("", 9)},
		"uneven modes":    {Light: longer("#112233", 9), Dark: palette()},
		"a name":          {Light: palette("teal")},
		"short hex":       {Light: palette("#abc")},
		"transparent":     {Light: palette("#12355b80")},
		"a line after it": {Light: palette("#12355b\n")},
		"a bad positive":  {Light: &glintv1.ChartColorSet{Palette: palette().Palette, Positive: "green"}},
		"a bad negative":  {Light: &glintv1.ChartColorSet{Palette: palette().Palette, Negative: "red"}},
		"a bad dark one":  {Light: palette(), Dark: palette("url(x)")},
	} {
		if err := set(bad); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("%s: %v", name, err)
		}
	}
	if got := get(); !proto.Equal(got, kept) {
		t.Errorf("a refused change was kept: %v", got)
	}
}
