package dashboards_test

import (
	"strings"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/dashboards"
)

func text(markdown string, column, row, width, height int32) *glintv1.DashboardText {
	return &glintv1.DashboardText{
		Markdown: markdown,
		Place:    &glintv1.GridPlace{Column: column, Row: row, Width: width, Height: height},
	}
}

func TestDashboardsAreSavedWithTheirText(t *testing.T) {
	f := newFixture(t)
	ctx := f.signIn(t, "ada")
	folder := f.myFolder(t, ctx)
	// Kept exactly as written.
	const notes = "# Sales\n\n- one  \n- <b>two</b> 売上\n"
	below := text("Below", 16, 2, 16, 6)
	below.Padding = glintv1.TextPadding_TEXT_PADDING_EXTRA_LARGE
	d := f.create(t, ctx, folder, &glintv1.DashboardInput{
		Name:   "Sales",
		Charts: []*glintv1.DashboardChart{chart("Revenue", "", 0, 2, 16, 6)},
		Texts:  []*glintv1.DashboardText{below, text(notes, 0, 0, 32, 2)},
	})
	if d.Texts[0].Padding != glintv1.TextPadding_TEXT_PADDING_UNSPECIFIED || d.Texts[1].Padding != glintv1.TextPadding_TEXT_PADDING_EXTRA_LARGE {
		t.Fatalf("padding %+v", d.Texts)
	}
	// In reading order.
	if len(d.Texts) != 2 || d.Texts[0].Markdown != notes || d.Texts[0].Id == "" || d.Texts[1].Place.Column != 16 || d.Texts[0].Place.Height != 2 {
		t.Fatalf("created %+v", d.Texts)
	}

	// A copy gets ids of its own, and leaves the original alone.
	copied := f.create(t, ctx, folder, &glintv1.DashboardInput{Name: "Copy", Texts: d.Texts})
	if len(copied.Texts) != 2 || copied.Texts[0].Id == d.Texts[0].Id {
		t.Fatalf("copied %+v", copied.Texts)
	}

	// What an update keeps keeps its id, and another dashboard's id is replaced.
	kept := d.Texts[0]
	kept.Markdown = "Changed"
	taken := copied.Texts[1]
	res, err := f.UpdateDashboard(ctx, connect.NewRequest(&glintv1.UpdateDashboardRequest{
		Id: d.Id, Version: 1, Input: &glintv1.DashboardInput{Name: "Sales", Texts: []*glintv1.DashboardText{kept, taken}},
	}))
	if err != nil {
		t.Fatal(err)
	}
	got := res.Msg.Dashboard.Texts
	if len(got) != 2 || got[0].Id != kept.Id || got[0].Markdown != "Changed" || got[1].Id == taken.Id || got[1].Id == "" {
		t.Fatalf("updated %+v", got)
	}

	list, err := f.charts.ListCharts(ctx, connect.NewRequest(&glintv1.ListChartsRequest{FolderId: folder}))
	if err != nil {
		t.Fatal(err)
	}
	if s := list.Msg.Dashboards; len(s) != 2 || s[1].ChartCount != 0 || s[1].TextCount != 2 {
		t.Fatalf("listed %+v", s)
	}

	// Leaving it out removes it, and deleting a dashboard deletes its text.
	res, err = f.UpdateDashboard(ctx, connect.NewRequest(&glintv1.UpdateDashboardRequest{
		Id: d.Id, Version: 2, Input: &glintv1.DashboardInput{Name: "Sales"},
	}))
	if err != nil || len(res.Msg.Dashboard.Texts) != 0 {
		t.Fatalf("emptied: %v %+v", err, res)
	}
	if _, err := f.DeleteDashboard(ctx, connect.NewRequest(&glintv1.DeleteDashboardRequest{Id: copied.Id})); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := f.pool.QueryRow(ctx, `SELECT count(*) FROM dashboard_texts`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("text left: %d %v", left, err)
	}
}

func TestDashboardTextIsChecked(t *testing.T) {
	f := newFixture(t)
	ctx := f.signIn(t, "ada")
	folder := f.myFolder(t, ctx)
	many := make([]*glintv1.DashboardText, dashboards.MaxTexts+1)
	for i := range many {
		many[i] = text("T", 0, int32(i)*2, 4, 2)
	}
	withID := func(id string, row int32) *glintv1.DashboardText {
		out := text("A", 0, row, 4, 2)
		out.Id = id
		return out
	}
	const id = "6f1f3c1e-5f6b-4f7e-9a59-0d7b0a1d2c3e"
	for _, c := range []struct {
		name  string
		texts []*glintv1.DashboardText
		want  string
	}{
		{"too many", many, "at most 50 text sections"},
		{"empty", []*glintv1.DashboardText{text(" \n", 0, 0, 4, 2)}, "is empty"},
		{"too long", []*glintv1.DashboardText{text(strings.Repeat("é", dashboards.MaxText+1), 0, 0, 4, 2)}, "at most 10000 characters"},
		{"too short", []*glintv1.DashboardText{text("A", 0, 0, 4, 1)}, "2 to 48 boxes high"},
		{"too tall", []*glintv1.DashboardText{text("A", 0, 0, 4, 49)}, "2 to 48 boxes high"},
		{"too narrow", []*glintv1.DashboardText{text("A", 0, 0, 3, 2)}, "4 to 32 boxes wide"},
		{"off the grid", []*glintv1.DashboardText{text("A", 30, 0, 4, 2)}, "A text section: Keep it inside"},
		{"no place", []*glintv1.DashboardText{{Markdown: "A"}}, "place on the grid"},
		{"over a chart", []*glintv1.DashboardText{text("A", 28, 103, 4, 2)}, "the chart “Revenue” overlap"},
		{"over text", []*glintv1.DashboardText{text("A", 0, 0, 8, 2), text("B", 7, 1, 4, 2)}, "Two text sections overlap"},
		{"bad id", []*glintv1.DashboardText{withID("x", 0)}, "id isn't one Glint made"},
		{"unknown padding", []*glintv1.DashboardText{{Markdown: "A", Place: &glintv1.GridPlace{Width: 4, Height: 2}, Padding: 9}}, "padding"},
		{"same id", []*glintv1.DashboardText{withID(id, 0), withID(id, 2)}, "have the same id"},
		{"null character", []*glintv1.DashboardText{text("a\x00b", 0, 0, 4, 2)}, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			_, err := f.CreateDashboard(ctx, connect.NewRequest(&glintv1.CreateDashboardRequest{
				FolderId: folder, Input: &glintv1.DashboardInput{
					Name: "D", Texts: c.texts,
					Charts: []*glintv1.DashboardChart{chart("Revenue", "", 28, 100, 4, 4)},
				},
			}))
			if code(err) != connect.CodeInvalidArgument || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("got %v, want %q", err, c.want)
			}
		})
	}
	// The longest and the most, with the smallest and the tallest.
	most := many[:dashboards.MaxTexts]
	most[0] = text(strings.Repeat("é", dashboards.MaxText), 4, 0, 28, 48)
	if d := f.create(t, ctx, folder, &glintv1.DashboardInput{Name: "Full", Texts: most}); len(d.Texts) != dashboards.MaxTexts {
		t.Fatalf("stored %d", len(d.Texts))
	}
}
