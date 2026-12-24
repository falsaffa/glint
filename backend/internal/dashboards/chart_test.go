package dashboards_test

import (
	"strings"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

func TestSavingOneChart(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.signIn(t, "ben")
	shop := f.connection(t, "Shop")
	finance := f.folder(t, ada, "Finance")
	d := f.create(t, ada, finance, &glintv1.DashboardInput{
		Name:   "Sales",
		Charts: []*glintv1.DashboardChart{filtered("A", newA, shop, 0), chart("C", shop, 16, 0, 8, 8)},
		Filters: []*glintv1.DashboardFilter{
			{Id: orderDate, Name: "Order date", Kind: glintv1.FilterKind_FILTER_KIND_DATE, Links: []*glintv1.FilterLink{{ChartId: newA, FilterId: dateFilter}}},
			{Id: status, Name: "Status", Kind: glintv1.FilterKind_FILTER_KIND_TEXT, Links: []*glintv1.FilterLink{{ChartId: newA, FilterId: textFilter}}},
		},
	})
	a := d.Charts[0]

	// Ben renames the dashboard meanwhile. Ada's save of one chart still goes through: the last save wins.
	if _, err := f.RenameDashboard(ben, connect.NewRequest(&glintv1.RenameDashboardRequest{Id: d.Id, Name: "Sales by month"})); err != nil {
		t.Fatal(err)
	}
	changed := proto.Clone(a).(*glintv1.DashboardChart)
	changed.Title = "Paid orders"
	// Without the status condition, so its filter goes, and the Status dashboard filter loses its link.
	changed.Sql = "SELECT count(*) FROM orders WHERE created_at >= '2026-01-01'"
	changed.Filters = changed.Filters[:1]
	// Its place isn't changed this way.
	changed.Place = &glintv1.GridPlace{Column: 24, Row: 30, Width: 4, Height: 4}
	res, err := f.UpdateDashboardChart(ada, connect.NewRequest(&glintv1.UpdateDashboardChartRequest{DashboardId: d.Id, Chart: changed}))
	if err != nil {
		t.Fatal(err)
	}
	got := res.Msg.Dashboard
	if got.Name != "Sales by month" || got.Version != d.Version+2 || len(got.Charts) != 2 {
		t.Fatalf("got %v", got)
	}
	if c := got.Charts[0]; c.Id != a.Id || c.Title != "Paid orders" || c.Sql != changed.Sql || len(c.Filters) != 1 ||
		!proto.Equal(c.Place, a.Place) {
		t.Errorf("the chart is %v", c)
	}
	if c := got.Charts[1]; c.Title != "C" {
		t.Errorf("the other chart is %v", c)
	}
	if fs := got.Filters; len(fs[0].Links) != 1 || fs[0].Links[0].ChartId != a.Id || len(fs[1].Links) != 0 {
		t.Errorf("the filters are %v", fs)
	}

	// A filter that's now another kind loses its link too.
	changed.Filters[0].Kind = glintv1.FilterKind_FILTER_KIND_TEXT
	changed.Filters[0].Targets = nil
	changed.Filters = nil
	if res, err = f.UpdateDashboardChart(ada, connect.NewRequest(&glintv1.UpdateDashboardChartRequest{DashboardId: d.Id, Chart: changed})); err != nil {
		t.Fatal(err)
	}
	if fs := res.Msg.Dashboard.Filters; len(fs[0].Links) != 0 {
		t.Errorf("the filters are %v", fs)
	}

	// A chart the dashboard no longer has.
	gone := proto.Clone(changed).(*glintv1.DashboardChart)
	gone.Id = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d"
	_, err = f.UpdateDashboardChart(ada, connect.NewRequest(&glintv1.UpdateDashboardChartRequest{DashboardId: d.Id, Chart: gone}))
	if code(err) != connect.CodeNotFound || !strings.Contains(err.Error(), "isn't on the dashboard any more") {
		t.Errorf("a missing chart gave %v", err)
	}

	// Someone who can only view the dashboard can't.
	if _, err := auth.NewStore(f.pool).AddUser(t.Context(), auth.Identity{Issuer: "test", Subject: "cy", Email: "cy@example.com", Name: "Cy"}, auth.RoleViewer); err != nil {
		t.Fatal(err)
	}
	cy := f.signIn(t, "cy")
	if _, err := f.UpdateDashboardChart(cy, connect.NewRequest(&glintv1.UpdateDashboardChartRequest{DashboardId: d.Id, Chart: changed})); code(err) != connect.CodePermissionDenied {
		t.Errorf("a Viewer gave %v", err)
	}

	// Without Can query, Ben can change anything but the SQL.
	if _, err := f.pool.Exec(t.Context(), `DELETE FROM connection_grants WHERE connection_id = $1`, shop); err != nil {
		t.Fatal(err)
	}
	changed.Title = "Orders"
	if _, err := f.UpdateDashboardChart(ben, connect.NewRequest(&glintv1.UpdateDashboardChartRequest{DashboardId: d.Id, Chart: changed})); err != nil {
		t.Errorf("a new title gave %v", err)
	}
	changed.Sql = "SELECT 1"
	if _, err := f.UpdateDashboardChart(ben, connect.NewRequest(&glintv1.UpdateDashboardChartRequest{DashboardId: d.Id, Chart: changed})); code(err) != connect.CodePermissionDenied {
		t.Errorf("new SQL gave %v", err)
	}
}

func TestSavingOverSomeoneElse(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	shop := f.connection(t, "Shop")
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DashboardInput{Name: "Sales", Charts: []*glintv1.DashboardChart{chart("A", shop, 0, 0, 8, 8)}})
	if _, err := f.RenameDashboard(ada, connect.NewRequest(&glintv1.RenameDashboardRequest{Id: d.Id, Name: "Renamed"})); err != nil {
		t.Fatal(err)
	}
	in := &glintv1.DashboardInput{Name: "Mine", Charts: d.Charts}
	_, err := f.UpdateDashboard(ada, connect.NewRequest(&glintv1.UpdateDashboardRequest{Id: d.Id, Version: d.Version, Input: in}))
	if code(err) != connect.CodeAborted {
		t.Fatalf("a stale save gave %v", err)
	}
	res, err := f.UpdateDashboard(ada, connect.NewRequest(&glintv1.UpdateDashboardRequest{Id: d.Id, Version: d.Version, Input: in, Overwrite: true}))
	if err != nil {
		t.Fatal(err)
	}
	if got := res.Msg.Dashboard; got.Name != "Mine" || got.Version != d.Version+2 {
		t.Errorf("got %v", got)
	}
}

func TestRunningWithTheChartsOwnValues(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	shop := f.connection(t, "Shop")
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DashboardInput{
		Name:   "Sales",
		Charts: []*glintv1.DashboardChart{filtered("A", newA, shop, 0)},
		Filters: []*glintv1.DashboardFilter{
			{Id: status, Name: "Status", Kind: glintv1.FilterKind_FILTER_KIND_TEXT, Links: []*glintv1.FilterLink{{ChartId: newA, FilterId: textFilter}}},
		},
	})
	run := func(req *glintv1.RunDashboardChartRequest) (string, []*glintv1.FilterValue) {
		t.Helper()
		req.DashboardId, req.ChartId = d.Id, d.Charts[0].Id
		res, err := f.RunDashboardChart(ada, connect.NewRequest(req))
		if err != nil {
			t.Fatal(err)
		}
		if e := res.Msg.GetError(); e != nil {
			return e.Message, nil
		}
		return "", f.runner.runs[len(f.runner.runs)-1].values
	}
	paid := &glintv1.FilterValue{Value: &glintv1.FilterValue_Text{Text: &glintv1.TextValues{Values: []string{"paid"}}}}
	// The chart's own values take the place of the dashboard's, which needs no Can query.
	if _, err := f.pool.Exec(t.Context(), `DELETE FROM connection_grants WHERE connection_id = $1`, shop); err != nil {
		t.Fatal(err)
	}
	_, values := run(&glintv1.RunDashboardChartRequest{
		Filters:      []*glintv1.DashboardFilterValue{{FilterId: status, Value: paid}},
		ChartFilters: []*glintv1.DashboardFilterValue{{FilterId: dateFilter, Value: lastMonth()}},
	})
	if len(values) != 1 || values[0].Name != "Created at" || values[0].Targets[0] != "main/where/created_at" || values[0].GetTime() == nil {
		t.Errorf("ran with %v", values)
	}
	if msg, _ := run(&glintv1.RunDashboardChartRequest{ChartFilters: []*glintv1.DashboardFilterValue{{FilterId: orderDate, Value: lastMonth()}}}); !strings.HasPrefix(msg, "This chart doesn't have one of the filters") {
		t.Errorf("an unknown filter gave %q", msg)
	}
}

func TestShowingADashboardsChart(t *testing.T) {
	f := newFixture(t)
	ctx := f.signIn(t, "ada")
	d := f.create(t, ctx, f.myFolder(t, ctx), &glintv1.DashboardInput{Name: "D", Charts: []*glintv1.DashboardChart{chart("Orders", f.connection(t, "Shop"), 0, 0, 4, 4)}})

	res, err := f.ShowDashboardChart(ctx, connect.NewRequest(&glintv1.ShowDashboardChartRequest{DashboardId: d.Id, ChartId: d.Charts[0].Id}))
	if err != nil {
		t.Fatal(err)
	}
	shown := res.Msg.GetChart()
	if shown.GetName() != "Orders" || shown.Config == "" || shown.Result == nil || len(shown.Colors.GetLight().GetPalette()) == 0 || shown.TimeZone != "UTC" {
		t.Errorf("got %+v", shown)
	}
	if want := "https://glint.example/dashboards/" + d.Id + "/charts/" + d.Charts[0].Id; shown.GetUrl() != want {
		t.Errorf("got link %q, want %q", shown.GetUrl(), want)
	}
	if _, err := f.ShowDashboardChart(f.signIn(t, "bob"), connect.NewRequest(&glintv1.ShowDashboardChartRequest{DashboardId: d.Id, ChartId: d.Charts[0].Id})); code(err) != connect.CodeNotFound {
		t.Errorf("someone else: %v", err)
	}
}
