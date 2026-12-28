package dashboards_test

import (
	"context"
	"errors"
	"net/url"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/dashboards"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

type fixture struct {
	*dashboards.Service
	charts  *charts.Service
	folders *folders.Service
	pool    *pgxpool.Pool
	runner  *fakeRunner
}

// fakeRunner records what it's asked to run. The real one is tested with the connections.
type fakeRunner struct{ runs, listed []run }

type run struct {
	connectionID, sql string
	values            []*glintv1.FilterValue
	keep              connections.Keep
}

// ranAt is when every query of a fakeRunner ran.
var ranAt = time.Date(2026, 12, 25, 9, 30, 0, 0, time.UTC)

func (r *fakeRunner) RunKept(_ context.Context, connectionID, sql string, values []*glintv1.FilterValue, keep connections.Keep) (*glintv1.QueryResult, time.Time, *glintv1.QueryError, error) {
	r.runs = append(r.runs, run{connectionID, sql, values, keep})
	return &glintv1.QueryResult{}, ranAt, nil, nil
}

// ListValues offers two cities for any text target, and records what it was asked.
func (r *fakeRunner) ListValues(_ context.Context, connectionID, sql, target string) (*glintv1.ListFilterValuesResponse, error) {
	r.listed = append(r.listed, run{connectionID: connectionID, sql: sql + " " + target})
	return &glintv1.ListFilterValuesResponse{Values: []string{"Leeds", "York"}, FromColumn: true}, nil
}

func (r *fakeRunner) FindTargets(_ context.Context, _, sql string) (filters.Result, error) {
	return filters.Find(filters.Postgres, sql, nil), nil
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	ctx := t.Context()
	pool, err := database.Open(ctx, testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(ctx, pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	runner := &fakeRunner{}
	return &fixture{
		Service: &dashboards.Service{Store: dashboards.NewStore(pool, nil), Runner: runner, BaseURL: &url.URL{Scheme: "https", Host: "glint.example"}},
		charts:  &charts.Service{Store: charts.NewStore(pool, nil)},
		folders: &folders.Service{Store: folders.NewStore(pool)},
		pool:    pool,
		runner:  runner,
	}
}

func (f *fixture) signIn(t *testing.T, subject string) context.Context {
	t.Helper()
	store := auth.NewStore(f.pool)
	id := auth.Identity{Issuer: "test", Subject: subject, Email: subject + "@example.com", Name: subject}
	token, err := store.SignIn(t.Context(), id)
	if errors.Is(err, auth.ErrNotInvited) {
		// Glint is invitation only, so add them first. A new Glint's first
		// person is its Admin, as its setup link would make them.
		role := auth.RoleEditor
		if errors.Is(err, auth.ErrNotSetUp) {
			role = auth.RoleAdmin
		}
		if _, err := store.AddUser(t.Context(), id, role); err != nil {
			t.Fatal(err)
		}
		token, err = store.SignIn(t.Context(), id)
	}
	if err != nil {
		t.Fatal(err)
	}
	user, err := store.UserByToken(t.Context(), token)
	if err != nil {
		t.Fatal(err)
	}
	return auth.WithUser(t.Context(), user)
}

func (f *fixture) myFolder(t *testing.T, ctx context.Context) string {
	t.Helper()
	res, err := f.folders.ListFolders(ctx, connect.NewRequest(&glintv1.ListFoldersRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	for _, folder := range res.Msg.Folders {
		if folder.MyFolder {
			return folder.Id
		}
	}
	t.Fatal("no My Folder")
	return ""
}

func (f *fixture) folder(t *testing.T, ctx context.Context, name string) string {
	t.Helper()
	res, err := f.folders.CreateFolder(ctx, connect.NewRequest(&glintv1.CreateFolderRequest{Name: name}))
	if err != nil {
		t.Fatal(err)
	}
	// An organization folder everyone can edit, as before folders had permissions.
	testdb.ShareWithEveryone(t, f.pool, res.Msg.Folder.Id, testdb.Editor)
	return res.Msg.Folder.Id
}

// connection adds a connection row directly. Dashboards only refer to it.
func (f *fixture) connection(t *testing.T, name string) string {
	t.Helper()
	var id string
	err := f.pool.QueryRow(t.Context(), `
		INSERT INTO connections (id, name, host, port, database_name, username, secret_encrypted, ssl_mode)
		VALUES (gen_random_uuid(), $1, 'db', 5432, 'shop', 'reader', '\x00', 'disable') RETURNING id`, name).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	// Everyone can query it, as on an install from before connections had permissions.
	if _, err := f.pool.Exec(t.Context(), `
		INSERT INTO connection_grants (connection_id, group_id) SELECT $1, id FROM groups WHERE everyone`, id); err != nil {
		t.Fatal(err)
	}
	return id
}

const config = `{"version": 1, "type": "pie", "slices": {"column": "city"}, "value": {"column": "total"}}`

func chart(title, connectionID string, column, row, width, height int32) *glintv1.DashboardChart {
	return &glintv1.DashboardChart{
		Title: title, ConnectionId: connectionID, Query: "SELECT '" + title + "'", Config: config,
		Place: &glintv1.GridPlace{Column: column, Row: row, Width: width, Height: height},
	}
}

func (f *fixture) create(t *testing.T, ctx context.Context, folderID string, in *glintv1.DashboardInput) *glintv1.Dashboard {
	t.Helper()
	res, err := f.CreateDashboard(ctx, connect.NewRequest(&glintv1.CreateDashboardRequest{FolderId: folderID, Input: in}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Dashboard
}

func code(err error) connect.Code {
	var e *connect.Error
	if errors.As(err, &e) {
		return e.Code()
	}
	return connect.CodeUnknown
}

func TestDashboardsAreSavedWithTheirCharts(t *testing.T) {
	f := newFixture(t)
	ctx := f.signIn(t, "ada")
	shop := f.connection(t, "Shop")
	d := f.create(t, ctx, f.myFolder(t, ctx), &glintv1.DashboardInput{
		Name: " Sales ", Description: "Weekly",
		Charts: []*glintv1.DashboardChart{chart("Revenue", shop, 0, 0, 8, 6), chart("Orders", shop, 8, 0, 8, 6)},
	})
	if d.Name != "Sales" || d.Version != 1 || len(d.Charts) != 2 || d.CreatedBy != "ada" {
		t.Fatalf("created %+v", d)
	}
	if d.Charts[0].Title != "Revenue" || d.Charts[1].Place.Column != 8 || d.Charts[0].Id == "" {
		t.Fatalf("charts %+v", d.Charts)
	}

	// Update replaces the charts. Ones it keeps keep their ids, and new ones get theirs.
	kept := d.Charts[1]
	kept.Title = "All orders"
	kept.Place = &glintv1.GridPlace{Column: 0, Row: 0, Width: 16, Height: 4}
	updated, err := f.UpdateDashboard(ctx, connect.NewRequest(&glintv1.UpdateDashboardRequest{
		Id: d.Id, Version: 1,
		Input: &glintv1.DashboardInput{Name: "Sales", Charts: []*glintv1.DashboardChart{kept, chart("Refunds", shop, 0, 4, 4, 4)}},
	}))
	if err != nil {
		t.Fatal(err)
	}
	got := updated.Msg.Dashboard
	if got.Version != 2 || len(got.Charts) != 2 || got.Charts[0].Id != kept.Id || got.Charts[0].Title != "All orders" {
		t.Fatalf("updated %+v", got)
	}
	if got.Charts[1].Id == "" || got.Charts[1].Id == d.Charts[0].Id {
		t.Fatalf("new chart id %q", got.Charts[1].Id)
	}

	// Saving from an older version is refused.
	_, err = f.UpdateDashboard(ctx, connect.NewRequest(&glintv1.UpdateDashboardRequest{
		Id: d.Id, Version: 1, Input: &glintv1.DashboardInput{Name: "Mine"},
	}))
	if code(err) != connect.CodeAborted {
		t.Fatalf("stale save: %v", err)
	}

	// Renaming counts as a save. Moving doesn't.
	renamed, err := f.RenameDashboard(ctx, connect.NewRequest(&glintv1.RenameDashboardRequest{Id: d.Id, Name: "Sales 2026"}))
	if err != nil || renamed.Msg.Dashboard.Version != 3 {
		t.Fatalf("rename: %v %+v", err, renamed)
	}
	finance := f.folder(t, ctx, "Finance")
	moved, err := f.MoveDashboard(ctx, connect.NewRequest(&glintv1.MoveDashboardRequest{Id: d.Id, FolderId: finance}))
	if err != nil || moved.Msg.Dashboard.Version != 3 || moved.Msg.Dashboard.FolderId != finance {
		t.Fatalf("move: %v %+v", err, moved)
	}

	// Folders list dashboards beside charts, and a folder holding one can't be deleted.
	list, err := f.charts.ListCharts(ctx, connect.NewRequest(&glintv1.ListChartsRequest{FolderId: finance}))
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Msg.Dashboards) != 1 || list.Msg.Dashboards[0].Name != "Sales 2026" || list.Msg.Dashboards[0].ChartCount != 2 {
		t.Fatalf("listed %+v", list.Msg.Dashboards)
	}
	if _, err := f.folders.DeleteFolder(ctx, connect.NewRequest(&glintv1.DeleteFolderRequest{Id: finance})); code(err) != connect.CodeFailedPrecondition {
		t.Fatalf("deleting a folder with a dashboard: %v", err)
	}

	// Deleting a dashboard deletes its charts.
	if _, err := f.DeleteDashboard(ctx, connect.NewRequest(&glintv1.DeleteDashboardRequest{Id: d.Id})); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := f.pool.QueryRow(ctx, `SELECT count(*) FROM dashboard_charts`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("charts left: %d %v", left, err)
	}
	if _, err := f.GetDashboard(ctx, connect.NewRequest(&glintv1.GetDashboardRequest{Id: d.Id})); code(err) != connect.CodeNotFound {
		t.Fatalf("deleted dashboard: %v", err)
	}
}

func TestCopiesNeverShareCharts(t *testing.T) {
	f := newFixture(t)
	ctx := f.signIn(t, "ada")
	folder := f.myFolder(t, ctx)
	first := f.create(t, ctx, folder, &glintv1.DashboardInput{Name: "First", Charts: []*glintv1.DashboardChart{chart("A", "", 0, 0, 4, 4)}})

	// Save as… sends the charts with their ids, and the copy gets new ones.
	copied := f.create(t, ctx, folder, &glintv1.DashboardInput{Name: "Copy", Charts: first.Charts})
	if copied.Charts[0].Id == first.Charts[0].Id {
		t.Fatal("the copy shares a chart id")
	}
	// So does a chart from another dashboard sent in an update.
	second := f.create(t, ctx, folder, &glintv1.DashboardInput{Name: "Second"})
	res, err := f.UpdateDashboard(ctx, connect.NewRequest(&glintv1.UpdateDashboardRequest{
		Id: second.Id, Version: 1, Input: &glintv1.DashboardInput{Name: "Second", Charts: first.Charts},
	}))
	if err != nil {
		t.Fatal(err)
	}
	if res.Msg.Dashboard.Charts[0].Id == first.Charts[0].Id {
		t.Fatal("an update took another dashboard's chart id")
	}
	// The original is untouched.
	again, err := f.GetDashboard(ctx, connect.NewRequest(&glintv1.GetDashboardRequest{Id: first.Id}))
	if err != nil || len(again.Msg.Dashboard.Charts) != 1 || again.Msg.Dashboard.Charts[0].Id != first.Charts[0].Id {
		t.Fatalf("original: %v %+v", err, again)
	}
}

func TestOnlyTheOwnerSeesADashboardInMyFolder(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	bob := f.signIn(t, "bob")
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DashboardInput{Name: "Private", Charts: []*glintv1.DashboardChart{chart("A", f.connection(t, "Shop"), 0, 0, 4, 4)}})

	if _, err := f.GetDashboard(bob, connect.NewRequest(&glintv1.GetDashboardRequest{Id: d.Id})); code(err) != connect.CodeNotFound {
		t.Fatalf("get: %v", err)
	}
	if _, err := f.RunDashboardChart(bob, connect.NewRequest(&glintv1.RunDashboardChartRequest{DashboardId: d.Id, ChartId: d.Charts[0].Id})); code(err) != connect.CodeNotFound {
		t.Fatalf("run: %v", err)
	}
	if _, err := f.UpdateDashboard(bob, connect.NewRequest(&glintv1.UpdateDashboardRequest{Id: d.Id, Version: 1, Input: &glintv1.DashboardInput{Name: "Mine"}})); code(err) != connect.CodeNotFound {
		t.Fatalf("update: %v", err)
	}
	if _, err := f.DeleteDashboard(bob, connect.NewRequest(&glintv1.DeleteDashboardRequest{Id: d.Id})); code(err) != connect.CodeNotFound {
		t.Fatalf("delete: %v", err)
	}
	if _, err := f.CreateDashboard(bob, connect.NewRequest(&glintv1.CreateDashboardRequest{FolderId: f.myFolder(t, ada), Input: &glintv1.DashboardInput{Name: "In"}})); code(err) != connect.CodeNotFound {
		t.Fatalf("create in someone's My Folder: %v", err)
	}
	if len(f.runner.runs) != 0 {
		t.Fatalf("ran %+v", f.runner.runs)
	}
}

func TestRunningAChartUsesTheStoredSQL(t *testing.T) {
	f := newFixture(t)
	ctx := f.signIn(t, "ada")
	shop := f.connection(t, "Shop")
	folder := f.myFolder(t, ctx)
	d := f.create(t, ctx, folder, &glintv1.DashboardInput{Name: "D", Charts: []*glintv1.DashboardChart{
		chart("Revenue", shop, 0, 0, 4, 4), chart("Orders", shop, 4, 0, 4, 4),
	}})
	other := f.create(t, ctx, folder, &glintv1.DashboardInput{Name: "Other", Charts: []*glintv1.DashboardChart{chart("Elsewhere", shop, 0, 0, 4, 4)}})

	res, err := f.RunDashboardChart(ctx, connect.NewRequest(&glintv1.RunDashboardChartRequest{DashboardId: d.Id, ChartId: d.Charts[1].Id}))
	if err != nil || res.Msg.GetResult() == nil {
		t.Fatalf("run: %v %+v", err, res)
	}
	if r := f.runner.runs; len(r) != 1 || r[0].connectionID != shop || r[0].sql != "SELECT 'Orders'" || r[0].values != nil {
		t.Fatalf("ran %+v", f.runner.runs)
	}

	// A chart from another dashboard isn't this one's.
	_, err = f.RunDashboardChart(ctx, connect.NewRequest(&glintv1.RunDashboardChartRequest{DashboardId: d.Id, ChartId: other.Charts[0].Id}))
	if code(err) != connect.CodeNotFound {
		t.Fatalf("another dashboard's chart: %v", err)
	}

	// Deleting the connection keeps the charts, which then ask for a database.
	count, err := f.charts.CountCharts(ctx, connect.NewRequest(&glintv1.CountChartsRequest{ConnectionId: shop}))
	if err != nil || count.Msg.Count != 3 {
		t.Fatalf("count: %v %+v", err, count)
	}
	if _, err := f.pool.Exec(ctx, `DELETE FROM connections WHERE id = $1`, shop); err != nil {
		t.Fatal(err)
	}
	_, err = f.RunDashboardChart(ctx, connect.NewRequest(&glintv1.RunDashboardChartRequest{DashboardId: d.Id, ChartId: d.Charts[0].Id}))
	if code(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "connection was deleted") {
		t.Fatalf("no connection: %v", err)
	}
	if len(f.runner.runs) != 1 {
		t.Fatalf("ran %+v", f.runner.runs)
	}
}

func TestDashboardsAreChecked(t *testing.T) {
	f := newFixture(t)
	ctx := f.signIn(t, "ada")
	folder := f.myFolder(t, ctx)
	many := make([]*glintv1.DashboardChart, dashboards.MaxCharts+1)
	for i := range many {
		many[i] = chart("C", "", 0, int32(i)*4, 4, 4)
	}
	cases := []struct {
		name   string
		charts []*glintv1.DashboardChart
		want   string
	}{
		{"too many", many, "at most 50 charts"},
		{"overlapping", []*glintv1.DashboardChart{chart("A", "", 0, 0, 8, 4), chart("B", "", 7, 3, 4, 4)}, "“A” and “B” overlap"},
		{"too wide", []*glintv1.DashboardChart{chart("A", "", 28, 0, 8, 4)}, "The chart “A”: Keep it inside"},
		{"too narrow", []*glintv1.DashboardChart{chart("A", "", 0, 0, 3, 4)}, "4 to 32 boxes wide"},
		{"too tall", []*glintv1.DashboardChart{chart("A", "", 0, 0, 4, 49)}, "4 to 48 boxes high"},
		{"no place", []*glintv1.DashboardChart{{Title: "A", Query: "SELECT 1", Config: config}}, "place on the grid"},
		{"no title", []*glintv1.DashboardChart{chart(" ", "", 0, 0, 4, 4)}, "A chart: Enter a name."},
		{"no SQL", []*glintv1.DashboardChart{{Title: "A", Config: config, Place: &glintv1.GridPlace{Width: 4, Height: 4}}}, "Write the chart's query"},
		{"newer config", []*glintv1.DashboardChart{{Title: "A", Query: "SELECT 1", Config: `{"version": 99}`, Place: &glintv1.GridPlace{Width: 4, Height: 4}}}, "newer release"},
		{"bad id", []*glintv1.DashboardChart{{Id: "x", Title: "A", Query: "SELECT 1", Config: config, Place: &glintv1.GridPlace{Width: 4, Height: 4}}}, "id isn't one Glint made"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := f.CreateDashboard(ctx, connect.NewRequest(&glintv1.CreateDashboardRequest{
				FolderId: folder, Input: &glintv1.DashboardInput{Name: "D", Charts: c.charts},
			}))
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("got %v, want %q", err, c.want)
			}
		})
	}

	// Touching edges isn't overlapping, and nothing above was stored.
	f.create(t, ctx, folder, &glintv1.DashboardInput{Name: "Fits", Charts: []*glintv1.DashboardChart{
		chart("A", "", 0, 0, 8, 4), chart("B", "", 8, 0, 8, 4), chart("C", "", 0, 4, 32, 4),
		// The smallest chart, at the grid's right edge, and the tallest.
		chart("D", "", 28, 0, 4, 4), chart("E", "", 0, 8, 4, 48),
	}})
	var n int
	if err := f.pool.QueryRow(ctx, `SELECT count(*) FROM dashboards`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("dashboards stored: %d %v", n, err)
	}
}

func TestDashboardChartsKeepTheirFilters(t *testing.T) {
	f := newFixture(t)
	ctx := f.signIn(t, "ada")
	conn := f.connection(t, "Shop")
	c := chart("Orders", conn, 0, 0, 8, 8)
	c.Query = "SELECT count(*) FROM orders WHERE created_at >= '2026-01-01' AND status = 'paid'"
	c.Filters = []*glintv1.ChartFilter{
		{Id: "6f1f3c1e-5f6b-4f7e-9a59-0d7b0a1d2c3e", Name: " Order date ", Targets: []string{"main/where/created_at"}},
		{Id: "0b6c7c8e-1d5a-4c3e-8f2a-9e1b2c3d4e5f", Name: "Status", Kind: glintv1.FilterKind_FILTER_KIND_TEXT, Targets: []string{"main/where/status"}},
	}
	d := f.create(t, ctx, f.myFolder(t, ctx), &glintv1.DashboardInput{Name: "Sales", Charts: []*glintv1.DashboardChart{c}})
	got, err := f.GetDashboard(ctx, connect.NewRequest(&glintv1.GetDashboardRequest{Id: d.Id}))
	if err != nil {
		t.Fatal(err)
	}
	fs := got.Msg.Dashboard.Charts[0].Filters
	if len(fs) != 2 || fs[0].Name != "Order date" || fs[0].Kind != glintv1.FilterKind_FILTER_KIND_DATE ||
		fs[1].Kind != glintv1.FilterKind_FILTER_KIND_TEXT || fs[1].Targets[0] != "main/where/status" {
		t.Fatalf("got filters %v", fs)
	}

	// They're checked against the chart's SQL, as a saved chart's are.
	gone := got.Msg.Dashboard.Charts[0]
	gone.Query = "SELECT count(*) FROM orders WHERE created_at >= '2026-01-01'"
	_, err = f.UpdateDashboard(ctx, connect.NewRequest(&glintv1.UpdateDashboardRequest{
		Id: d.Id, Version: d.Version, Input: &glintv1.DashboardInput{Name: "Sales", Charts: []*glintv1.DashboardChart{gone}},
	}))
	if code(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "The chart “Orders”: The filter “Status” isn't in the SQL any more.") {
		t.Errorf("a filter without its conditions gave %v", err)
	}
	wrongKind := chart("Orders", conn, 0, 0, 8, 8)
	wrongKind.Query = c.Query
	wrongKind.Filters = []*glintv1.ChartFilter{{Id: c.Filters[1].Id, Name: "Status", Kind: glintv1.FilterKind_FILTER_KIND_BOOLEAN, Targets: []string{"main/where/status"}}}
	_, err = f.UpdateDashboard(ctx, connect.NewRequest(&glintv1.UpdateDashboardRequest{
		Id: d.Id, Version: d.Version, Input: &glintv1.DashboardInput{Name: "Sales", Charts: []*glintv1.DashboardChart{wrongKind}},
	}))
	if code(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "is for true or false") {
		t.Errorf("a filter of the wrong kind gave %v", err)
	}
	noName := chart("Orders", conn, 0, 0, 8, 8)
	noName.Filters = []*glintv1.ChartFilter{{Id: c.Filters[1].Id, Name: " ", Targets: []string{"main/where/status"}}}
	_, err = f.UpdateDashboard(ctx, connect.NewRequest(&glintv1.UpdateDashboardRequest{
		Id: d.Id, Version: d.Version, Input: &glintv1.DashboardInput{Name: "Sales", Charts: []*glintv1.DashboardChart{noName}},
	}))
	if code(err) != connect.CodeInvalidArgument || !strings.Contains(err.Error(), "The chart “Orders”: Name each filter.") {
		t.Errorf("a filter without a name gave %v", err)
	}
}

// filtered is a chart with a date filter and a text filter.
func filtered(title, id, connectionID string, column int32) *glintv1.DashboardChart {
	c := chart(title, connectionID, column, 0, 8, 8)
	c.Id = id
	c.Query = "SELECT count(*) FROM orders WHERE created_at >= '2026-01-01' AND status = 'paid'"
	c.Filters = []*glintv1.ChartFilter{
		{Id: dateFilter, Name: "Created at", Targets: []string{"main/where/created_at"}},
		{Id: textFilter, Name: "Status", Kind: glintv1.FilterKind_FILTER_KIND_TEXT, Targets: []string{"main/where/status"}},
	}
	return c
}

const (
	dateFilter = "6f1f3c1e-5f6b-4f7e-9a59-0d7b0a1d2c3e"
	textFilter = "0b6c7c8e-1d5a-4c3e-8f2a-9e1b2c3d4e5f"
	orderDate  = "9d5e3a4b-2c1f-4e6d-8a7b-1c2d3e4f5a6b"
	status     = "3e4f5a6b-7c8d-4e9f-a0b1-c2d3e4f5a6b7"
	// Ids the browser made up for charts being added.
	newA = "11111111-1111-4111-8111-111111111111"
	newB = "22222222-2222-4222-8222-222222222222"
)

func lastMonth() *glintv1.FilterValue {
	return &glintv1.FilterValue{Value: &glintv1.FilterValue_Time{Time: &glintv1.TimeRange{Range: &glintv1.TimeRange_Relative{
		Relative: &glintv1.RelativeRange{Kind: glintv1.RelativeKind_RELATIVE_KIND_PREVIOUS, Unit: glintv1.TimeUnit_TIME_UNIT_MONTH},
	}}}}
}

func TestDashboardFiltersLinkToTheirChartsFilters(t *testing.T) {
	f := newFixture(t)
	ctx := f.signIn(t, "ada")
	conn := f.connection(t, "Shop")
	in := &glintv1.DashboardInput{
		Name:   "Sales",
		Charts: []*glintv1.DashboardChart{filtered("A", newA, conn, 0), filtered("B", newB, conn, 8), chart("C", conn, 16, 0, 8, 8)},
		Filters: []*glintv1.DashboardFilter{
			{
				Id: orderDate, Name: " Order date ", Kind: glintv1.FilterKind_FILTER_KIND_DATE, StartsAs: lastMonth(),
				Links: []*glintv1.FilterLink{{ChartId: newA, FilterId: dateFilter}, {ChartId: newB, FilterId: dateFilter}},
			},
			{Id: status, Name: "Status", Kind: glintv1.FilterKind_FILTER_KIND_TEXT, Links: []*glintv1.FilterLink{{ChartId: newB, FilterId: textFilter}}},
		},
	}
	d := f.create(t, ctx, f.myFolder(t, ctx), in)
	a, b := d.Charts[0].Id, d.Charts[1].Id
	if a == newA || b == newB {
		t.Fatal("new charts kept the ids the browser made up")
	}
	got, err := f.GetDashboard(ctx, connect.NewRequest(&glintv1.GetDashboardRequest{Id: d.Id}))
	if err != nil {
		t.Fatal(err)
	}
	fs := got.Msg.Dashboard.Filters
	if len(fs) != 2 || fs[0].Name != "Order date" || len(fs[0].Links) != 2 ||
		fs[0].Links[0].ChartId != a || fs[0].Links[1].ChartId != b || fs[0].Links[1].FilterId != dateFilter ||
		fs[0].StartsAs.GetTime().GetRelative().GetUnit() != glintv1.TimeUnit_TIME_UNIT_MONTH || fs[1].StartsAs != nil ||
		fs[1].Links[0].ChartId != b {
		t.Fatalf("got filters %v", fs)
	}

	// A run applies each value to the chart's filters linked to it, and to no others.
	runChart := func(chartID string, values ...*glintv1.DashboardFilterValue) (run, string) {
		t.Helper()
		res, err := f.RunDashboardChart(ctx, connect.NewRequest(&glintv1.RunDashboardChartRequest{DashboardId: d.Id, ChartId: chartID, Filters: values}))
		if err != nil {
			t.Fatal(err)
		}
		if e := res.Msg.GetError(); e != nil {
			return run{}, e.Message
		}
		return f.runner.runs[len(f.runner.runs)-1], ""
	}
	paid := &glintv1.FilterValue{Value: &glintv1.FilterValue_Text{Text: &glintv1.TextValues{Values: []string{"paid"}}}}
	values := []*glintv1.DashboardFilterValue{{FilterId: orderDate, Value: lastMonth()}, {FilterId: status, Value: paid}}
	r, _ := runChart(a, values...)
	if len(r.values) != 1 || r.values[0].Targets[0] != "main/where/created_at" || r.values[0].Name != "Order date" || r.values[0].GetTime() == nil {
		t.Errorf("chart A ran with %v", r.values)
	}
	r, _ = runChart(b, values...)
	if len(r.values) != 2 || r.values[1].Targets[0] != "main/where/status" || r.values[1].GetText().Values[0] != "paid" {
		t.Errorf("chart B ran with %v", r.values)
	}
	if r, _ = runChart(d.Charts[2].Id, values...); len(r.values) != 0 {
		t.Errorf("chart C, linked to nothing, ran with %v", r.values)
	}
	if _, msg := runChart(a, &glintv1.DashboardFilterValue{FilterId: "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d", Value: lastMonth()}); !strings.HasPrefix(msg, "This dashboard doesn't have one of the filters any more.") {
		t.Errorf("an unknown filter gave %q", msg)
	}
	if _, msg := runChart(a, values[0], values[0]); msg != "The dashboard filter “Order date” was given two values." {
		t.Errorf("two values gave %q", msg)
	}

	// The server checks every link on save.
	save := func(change func(in *glintv1.DashboardInput)) error {
		t.Helper()
		current, err := f.GetDashboard(ctx, connect.NewRequest(&glintv1.GetDashboardRequest{Id: d.Id}))
		if err != nil {
			t.Fatal(err)
		}
		cur := current.Msg.Dashboard
		in := &glintv1.DashboardInput{Name: cur.Name, Charts: cur.Charts, Filters: cur.Filters}
		change(in)
		_, err = f.UpdateDashboard(ctx, connect.NewRequest(&glintv1.UpdateDashboardRequest{Id: d.Id, Version: cur.Version, Input: in}))
		return err
	}
	bad := map[string]struct {
		change func(in *glintv1.DashboardInput)
		code   connect.Code
		want   string
	}{
		"a removed chart":        {func(in *glintv1.DashboardInput) { in.Charts = in.Charts[:1] }, connect.CodeFailedPrecondition, "isn't on the dashboard any more"},
		"a removed chart filter": {func(in *glintv1.DashboardInput) { in.Charts[1].Filters = in.Charts[1].Filters[:1] }, connect.CodeFailedPrecondition, "“Status” is linked to a chart filter that isn't on the dashboard any more"},
		"another kind": {func(in *glintv1.DashboardInput) {
			in.Filters[1].Links = append(in.Filters[1].Links, &glintv1.FilterLink{ChartId: a, FilterId: dateFilter})
		}, connect.CodeInvalidArgument, "can't change “Created at” on “A”, which is another kind of filter"},
		"linked twice": {func(in *glintv1.DashboardInput) {
			in.Filters = append(in.Filters, &glintv1.DashboardFilter{Id: "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d", Name: "Again", Kind: glintv1.FilterKind_FILTER_KIND_DATE,
				Links: []*glintv1.FilterLink{{ChartId: a, FilterId: dateFilter}}})
		}, connect.CodeInvalidArgument, "“Created at” on “A” is linked to two dashboard filters, “Order date” and “Again”."},
		"a bad starting value": {func(in *glintv1.DashboardInput) {
			in.Filters[1].StartsAs = &glintv1.FilterValue{Value: &glintv1.FilterValue_Text{Text: &glintv1.TextValues{}}}
		}, connect.CodeInvalidArgument, "“Status” starts as a value Glint can't use. The filter “Status” has no values."},
		"a starting value of another kind": {func(in *glintv1.DashboardInput) { in.Filters[1].StartsAs = lastMonth() }, connect.CodeInvalidArgument, "starts as another kind of value"},
		"no name":                          {func(in *glintv1.DashboardInput) { in.Filters[0].Name = " " }, connect.CodeInvalidArgument, "Name each dashboard filter."},
	}
	for name, tt := range bad {
		err := save(tt.change)
		if code(err) != tt.code || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("%s: got %v", name, err)
		}
	}
	// A filter linked to nothing is fine, and Any fits any kind but dates.
	err = save(func(in *glintv1.DashboardInput) {
		in.Filters[1].Links = nil
		in.Filters[1].StartsAs = &glintv1.FilterValue{Value: &glintv1.FilterValue_Any{Any: &glintv1.AnyValue{}}}
	})
	if err != nil {
		t.Errorf("an unlinked filter gave %v", err)
	}
}

func TestViewersNeverGetTheChartsSQL(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	shop := f.connection(t, "Shop")
	id := "11111111-2222-4333-8444-555555555555"
	made := f.create(t, ada, f.folder(t, ada, "Finance"), &glintv1.DashboardInput{
		Name: "Sales", Charts: []*glintv1.DashboardChart{filtered("Orders", id, shop, 0)},
	})
	if made.Access != glintv1.FolderAccess_FOLDER_ACCESS_ADMIN || made.Charts[0].Query == "" {
		t.Fatalf("Ada's dashboard: %v", made)
	}

	if _, err := auth.NewStore(f.pool).AddUser(t.Context(), auth.Identity{Issuer: "test", Subject: "cy", Email: "cy@example.com", Name: "Cy"}, auth.RoleViewer); err != nil {
		t.Fatal(err)
	}
	cy := f.signIn(t, "cy")
	res, err := f.GetDashboard(cy, connect.NewRequest(&glintv1.GetDashboardRequest{Id: made.Id}))
	if err != nil {
		t.Fatal(err)
	}
	got := res.Msg.Dashboard
	if got.Access != glintv1.FolderAccess_FOLDER_ACCESS_VIEWER || got.Charts[0].Query != "" || len(got.Charts[0].Filters) != 2 {
		t.Fatalf("Cy got %v", got)
	}
	chartID := got.Charts[0].Id

	values, err := f.ListDashboardFilterValues(cy, connect.NewRequest(&glintv1.ListDashboardFilterValuesRequest{
		DashboardId: made.Id, ChartId: chartID, Target: "main/where/status",
	}))
	if err != nil || len(values.Msg.Values) != 2 {
		t.Fatalf("got %v, %v", values, err)
	}
	_, err = f.ListDashboardFilterValues(cy, connect.NewRequest(&glintv1.ListDashboardFilterValuesRequest{
		DashboardId: made.Id, ChartId: chartID, Target: "main/where/city",
	}))
	if code(err) != connect.CodeInvalidArgument {
		t.Fatalf("a target no filter names: %v", err)
	}
}
