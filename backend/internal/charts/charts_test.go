package charts_test

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

type fixture struct {
	*charts.Service
	folders *folders.Service
	pool    *pgxpool.Pool
	runner  *fakeRunner
}

// fakeRunner finds filters without a schema, and records what it's asked to
// run. The real one is tested with the connections.
type fakeRunner struct {
	runs, listed []run
	// What running gives, and the time in the database's time zone.
	result   *glintv1.QueryResult
	queryErr *glintv1.QueryError
	now      time.Time
}

type run struct {
	connectionID, sql string
	values            []*glintv1.FilterValue
}

// ListValues offers two cities for any text target, and records what it was asked.
func (r *fakeRunner) ListValues(_ context.Context, connectionID, sql, target string) (*glintv1.ListFilterValuesResponse, error) {
	r.listed = append(r.listed, run{connectionID: connectionID, sql: sql + " " + target})
	return &glintv1.ListFilterValuesResponse{Values: []string{"Leeds", "York"}, FromColumn: true}, nil
}

func (r *fakeRunner) FindTargets(_ context.Context, _, sql string) (filters.Result, error) {
	return filters.Find(filters.Postgres, sql, nil), nil
}

func (r *fakeRunner) Run(_ context.Context, connectionID, sql string, values []*glintv1.FilterValue) (*glintv1.QueryResult, *glintv1.QueryError, error) {
	r.runs = append(r.runs, run{connectionID, sql, values})
	if r.queryErr != nil {
		return nil, r.queryErr, nil
	}
	if r.result != nil {
		return r.result, nil, nil
	}
	return &glintv1.QueryResult{}, nil, nil
}

func (r *fakeRunner) LocalNow(context.Context, string) (time.Time, error) { return r.now, nil }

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
		Service: &charts.Service{Store: charts.NewStore(pool), Runner: runner, BaseURL: &url.URL{Scheme: "https", Host: "glint.example"}},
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

func (f *fixture) folder(t *testing.T, ctx context.Context, parentID, name string) string {
	t.Helper()
	res, err := f.folders.CreateFolder(ctx, connect.NewRequest(&glintv1.CreateFolderRequest{ParentId: parentID, Name: name}))
	if err != nil {
		t.Fatal(err)
	}
	// An organization folder everyone can edit, as before folders had permissions.
	if parentID == "" {
		testdb.ShareWithEveryone(t, f.pool, res.Msg.Folder.Id, testdb.Editor)
	}
	return res.Msg.Folder.Id
}

// connection adds a connection row directly. Charts only refer to it.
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

func input(name string) *glintv1.ChartInput {
	return &glintv1.ChartInput{
		Name:   name,
		Sql:    "SELECT 1 AS x, 2 AS y",
		Config: `{"version": 1, "type": "series", "x": {"column": "x"}, "series": [{"column": "y"}]}`,
	}
}

func (f *fixture) create(t *testing.T, ctx context.Context, folderID string, in *glintv1.ChartInput) *glintv1.Chart {
	t.Helper()
	res, err := f.CreateChart(ctx, connect.NewRequest(&glintv1.CreateChartRequest{FolderId: folderID, Input: in}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Chart
}

func (f *fixture) get(ctx context.Context, id string) (*glintv1.Chart, error) {
	res, err := f.GetChart(ctx, connect.NewRequest(&glintv1.GetChartRequest{Id: id}))
	if err != nil {
		return nil, err
	}
	return res.Msg.Chart, nil
}

func wantCode(t *testing.T, err error, want connect.Code) {
	t.Helper()
	if err == nil {
		t.Fatalf("got no error, want %v", want)
	}
	if got := connect.CodeOf(err); got != want {
		t.Fatalf("got %v (%v), want %v", got, err, want)
	}
}

func TestSavingAndOpeningAChart(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	conn := f.connection(t, "Shop")
	in := input("  Revenue by month ")
	in.Description, in.ConnectionId = "For the board", conn
	created := f.create(t, ada, f.myFolder(t, ada), in)
	if created.Name != "Revenue by month" || created.Version != 1 || created.CreatedBy != "ada" || created.UpdatedBy != "ada" {
		t.Fatalf("created %+v", created)
	}

	got, err := f.get(ada, created.Id)
	if err != nil {
		t.Fatal(err)
	}
	if got.Sql != in.Sql || got.ConnectionId != conn || got.Description != "For the board" || !strings.Contains(got.Config, `"type": "series"`) {
		t.Fatalf("got %+v", got)
	}

	list, err := f.ListCharts(ada, connect.NewRequest(&glintv1.ListChartsRequest{FolderId: created.FolderId}))
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Msg.Charts) != 1 || list.Msg.Charts[0].Type != "series" || list.Msg.Charts[0].UpdatedBy != "ada" {
		t.Fatalf("listed %+v", list.Msg.Charts)
	}
}

func TestChartsInMyFolderArePrivate(t *testing.T) {
	f := newFixture(t)
	ada, bob := f.signIn(t, "ada"), f.signIn(t, "bob")
	mine := f.myFolder(t, ada)
	drafts := f.folder(t, ada, mine, "Drafts")
	chart := f.create(t, ada, drafts, input("Secret"))
	shared := f.folder(t, bob, "", "Shared")

	_, err := f.get(bob, chart.Id)
	wantCode(t, err, connect.CodeNotFound)
	_, err = f.ListCharts(bob, connect.NewRequest(&glintv1.ListChartsRequest{FolderId: drafts}))
	wantCode(t, err, connect.CodeNotFound)
	_, err = f.CreateChart(bob, connect.NewRequest(&glintv1.CreateChartRequest{FolderId: mine, Input: input("Sneaky")}))
	wantCode(t, err, connect.CodeNotFound)
	_, err = f.UpdateChart(bob, connect.NewRequest(&glintv1.UpdateChartRequest{Id: chart.Id, Version: 1, Input: input("Mine now")}))
	wantCode(t, err, connect.CodeNotFound)
	_, err = f.RenameChart(bob, connect.NewRequest(&glintv1.RenameChartRequest{Id: chart.Id, Name: "Mine now"}))
	wantCode(t, err, connect.CodeNotFound)
	_, err = f.MoveChart(bob, connect.NewRequest(&glintv1.MoveChartRequest{Id: chart.Id, FolderId: shared}))
	wantCode(t, err, connect.CodeNotFound)
	_, err = f.DeleteChart(bob, connect.NewRequest(&glintv1.DeleteChartRequest{Id: chart.Id}))
	wantCode(t, err, connect.CodeNotFound)

	// Ada can't put her chart into Bob's My Folder either.
	_, err = f.MoveChart(ada, connect.NewRequest(&glintv1.MoveChartRequest{Id: chart.Id, FolderId: f.myFolder(t, bob)}))
	wantCode(t, err, connect.CodeNotFound)

	// Moving the folder out of My Folder, into a shared folder, shares the chart in it.
	if _, err := f.folders.MoveFolder(ada, connect.NewRequest(&glintv1.MoveFolderRequest{Id: drafts, ParentId: shared})); err != nil {
		t.Fatal(err)
	}
	if _, err := f.get(bob, chart.Id); err != nil {
		t.Fatal(err)
	}
	// And moving the chart back into Ada's My Folder hides it again.
	if _, err := f.MoveChart(ada, connect.NewRequest(&glintv1.MoveChartRequest{Id: chart.Id, FolderId: mine})); err != nil {
		t.Fatal(err)
	}
	_, err = f.get(bob, chart.Id)
	wantCode(t, err, connect.CodeNotFound)
}

func TestSavingOverSomeoneElsesSaveIsRefused(t *testing.T) {
	f := newFixture(t)
	ada, bob := f.signIn(t, "ada"), f.signIn(t, "bob")
	chart := f.create(t, ada, f.folder(t, ada, "", "Finance"), input("Revenue"))

	res, err := f.UpdateChart(bob, connect.NewRequest(&glintv1.UpdateChartRequest{Id: chart.Id, Version: 1, Input: input("Bob's revenue")}))
	if err != nil {
		t.Fatal(err)
	}
	if res.Msg.Chart.Version != 2 || res.Msg.Chart.UpdatedBy != "bob" || res.Msg.Chart.CreatedBy != "ada" {
		t.Fatalf("updated %+v", res.Msg.Chart)
	}
	// Ada still has version 1 open.
	_, err = f.UpdateChart(ada, connect.NewRequest(&glintv1.UpdateChartRequest{Id: chart.Id, Version: 1, Input: input("Ada's revenue")}))
	wantCode(t, err, connect.CodeAborted)

	// Renaming counts as a save. Moving doesn't change what's in the chart.
	renamed, err := f.RenameChart(ada, connect.NewRequest(&glintv1.RenameChartRequest{Id: chart.Id, Name: "Revenue (old)"}))
	if err != nil {
		t.Fatal(err)
	}
	moved, err := f.MoveChart(ada, connect.NewRequest(&glintv1.MoveChartRequest{Id: chart.Id, FolderId: f.myFolder(t, ada)}))
	if err != nil {
		t.Fatal(err)
	}
	if renamed.Msg.Chart.Version != 3 || moved.Msg.Chart.Version != 3 || moved.Msg.Chart.Name != "Revenue (old)" {
		t.Fatalf("renamed to version %d, moved to %d", renamed.Msg.Chart.Version, moved.Msg.Chart.Version)
	}
}

func TestOnlyTheOutlineOfAConfigIsChecked(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	mine := f.myFolder(t, ada)
	save := func(config string) error {
		in := input("Chart")
		in.Config = config
		_, err := f.CreateChart(ada, connect.NewRequest(&glintv1.CreateChartRequest{FolderId: mine, Input: in}))
		return err
	}
	for _, config := range []string{
		``, `[]`, `null`, `"chart"`, `{`, `{"type": "pie"}`, `{"version": "1"}`, `{"version": 1.5}`, `{"version": 0}`,
		`{"version": 1, "x": "` + strings.Repeat("a", charts.MaxConfigSize) + `"}`,
	} {
		wantCode(t, save(config), connect.CodeInvalidArgument)
	}
	// A newer version than this release knows.
	wantCode(t, save(fmt.Sprintf(`{"version": %d}`, charts.LatestConfigVersion+1)), connect.CodeFailedPrecondition)
	// The website checks the rest, so the server takes settings it doesn't know.
	if err := save(`{"version": 1, "type": "gauge", "needle": true}`); err != nil {
		t.Fatal(err)
	}
	// Postgres can't store a null character.
	wantCode(t, save(`{"version": 1, "title": {"text": "a\u0000b"}}`), connect.CodeInvalidArgument)
}

func TestNamesAndTextAreChecked(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	mine := f.myFolder(t, ada)
	for name, change := range map[string]func(*glintv1.ChartInput){
		"no name":          func(in *glintv1.ChartInput) { in.Name = " " },
		"long name":        func(in *glintv1.ChartInput) { in.Name = strings.Repeat("a", 101) },
		"long description": func(in *glintv1.ChartInput) { in.Description = strings.Repeat("a", 1001) },
		"no SQL":           func(in *glintv1.ChartInput) { in.Sql = "  " },
		"long SQL":         func(in *glintv1.ChartInput) { in.Sql = "SELECT " + strings.Repeat("1", charts.MaxSQLSize) },
		"bad connection":   func(in *glintv1.ChartInput) { in.ConnectionId = "nope" },
	} {
		in := input("Chart")
		change(in)
		_, err := f.CreateChart(ada, connect.NewRequest(&glintv1.CreateChartRequest{FolderId: mine, Input: in}))
		if err == nil {
			t.Errorf("%s: saved", name)
		}
	}
	// A connection that doesn't exist.
	in := input("Chart")
	in.ConnectionId = "00000000-0000-0000-0000-000000000000"
	_, err := f.CreateChart(ada, connect.NewRequest(&glintv1.CreateChartRequest{FolderId: mine, Input: in}))
	wantCode(t, err, connect.CodeFailedPrecondition)
	// A description can have several lines.
	in = input("Chart")
	in.Description = "One\nTwo"
	if got := f.create(t, ada, mine, in); got.Description != "One\nTwo" {
		t.Fatalf("description %q", got.Description)
	}
}

func TestFoldersWithChartsCantBeDeleted(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	folder := f.folder(t, ada, "", "Finance")
	chart := f.create(t, ada, folder, input("Revenue"))
	_, err := f.folders.DeleteFolder(ada, connect.NewRequest(&glintv1.DeleteFolderRequest{Id: folder}))
	wantCode(t, err, connect.CodeFailedPrecondition)
	if _, err := f.DeleteChart(ada, connect.NewRequest(&glintv1.DeleteChartRequest{Id: chart.Id})); err != nil {
		t.Fatal(err)
	}
	_, err = f.get(ada, chart.Id)
	wantCode(t, err, connect.CodeNotFound)
	if _, err := f.folders.DeleteFolder(ada, connect.NewRequest(&glintv1.DeleteFolderRequest{Id: folder})); err != nil {
		t.Fatal(err)
	}
}

func TestChartsOutliveTheirConnection(t *testing.T) {
	f := newFixture(t)
	ada, bob := f.signIn(t, "ada"), f.signIn(t, "bob")
	conn := f.connection(t, "Shop")
	for _, ctx := range []context.Context{ada, bob} {
		in := input("Chart")
		in.ConnectionId = conn
		f.create(t, ctx, f.myFolder(t, ctx), in)
	}
	// Everyone's charts count, including private ones.
	count, err := f.CountCharts(ada, connect.NewRequest(&glintv1.CountChartsRequest{ConnectionId: conn}))
	if err != nil {
		t.Fatal(err)
	}
	if count.Msg.Count != 2 {
		t.Fatalf("count %d", count.Msg.Count)
	}
	if _, err := f.pool.Exec(t.Context(), `DELETE FROM connections WHERE id = $1`, conn); err != nil {
		t.Fatal(err)
	}
	var left, without int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*), count(*) FILTER (WHERE connection_id IS NULL) FROM charts`).Scan(&left, &without); err != nil {
		t.Fatal(err)
	}
	if left != 2 || without != 2 {
		t.Fatalf("%d charts left, %d without a connection", left, without)
	}
}

// The website and the published schemas must agree with the server about the latest version.
func TestLatestConfigVersionMatchesTheWebsite(t *testing.T) {
	root := filepath.Join("..", "..", "..")
	upgrade, err := os.ReadFile(filepath.Join(root, "website", "src", "charts", "upgrade.ts"))
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`export const latestVersion = (\d+);`).FindSubmatch(upgrade)
	if m == nil {
		t.Fatal("upgrade.ts has no latestVersion")
	}
	if website, _ := strconv.Atoi(string(m[1])); website != charts.LatestConfigVersion {
		t.Fatalf("the website's latest version is %d, the server's %d", website, charts.LatestConfigVersion)
	}
	for v := 1; v <= charts.LatestConfigVersion; v++ {
		if _, err := os.Stat(filepath.Join(root, "schemas", fmt.Sprintf("chart-config.v%d.json", v))); err != nil {
			t.Errorf("no published schema for version %d: %v", v, err)
		}
	}
}

const filteredSQL = "SELECT count(*) AS n FROM orders WHERE created_at >= '2026-01-01'"

func filtered(connectionID string, list ...*glintv1.ChartFilter) *glintv1.ChartInput {
	in := input("Orders")
	in.Sql, in.ConnectionId, in.Filters = filteredSQL, connectionID, list
	return in
}

func orderDate() *glintv1.ChartFilter {
	return &glintv1.ChartFilter{Id: "6f1f3c1e-5f6b-4f7e-9a59-0d7b0a1d2c3e", Name: " Order date ", Targets: []string{"main/where/created_at"}}
}

func TestFiltersAreSavedAndChecked(t *testing.T) {
	f := newFixture(t)
	ctx := f.signIn(t, "ada")
	folderID := f.myFolder(t, ctx)
	conn := f.connection(t, "Shop")

	chart := f.create(t, ctx, folderID, filtered(conn, orderDate()))
	got, err := f.GetChart(ctx, connect.NewRequest(&glintv1.GetChartRequest{Id: chart.Id}))
	if err != nil {
		t.Fatal(err)
	}
	if fs := got.Msg.Chart.Filters; len(fs) != 1 || fs[0].Name != "Order date" || fs[0].Targets[0] != "main/where/created_at" {
		t.Fatalf("got filters %v", fs)
	}

	// Taking the condition out of the SQL can't leave a filter that changes nothing.
	gone := filtered(conn, orderDate())
	gone.Sql = "SELECT count(*) AS n FROM orders"
	_, err = f.UpdateChart(ctx, connect.NewRequest(&glintv1.UpdateChartRequest{Id: chart.Id, Version: chart.Version, Input: gone}))
	if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "The filter “Order date” isn't in the SQL any more") {
		t.Errorf("saving without the condition gave %v", err)
	}
	unreadable := filtered(conn, orderDate())
	unreadable.Sql = "SELECT FROM WHERE"
	_, err = f.UpdateChart(ctx, connect.NewRequest(&glintv1.UpdateChartRequest{Id: chart.Id, Version: chart.Version, Input: unreadable}))
	if connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("saving filters with SQL Glint can't read gave %v", err)
	}
	// Without filters, Glint doesn't need to read the SQL.
	unreadable.Filters = nil
	if _, err := f.UpdateChart(ctx, connect.NewRequest(&glintv1.UpdateChartRequest{Id: chart.Id, Version: chart.Version, Input: unreadable})); err != nil {
		t.Errorf("saving SQL Glint can't read, without filters, gave %v", err)
	}

	if fs := got.Msg.Chart.Filters; fs[0].Kind != glintv1.FilterKind_FILTER_KIND_DATE {
		t.Errorf("a filter saved without a kind is %v", fs[0].Kind)
	}

	// A filter keeps its kind, and changes only conditions of that kind.
	withStatus := filtered(conn, orderDate(), &glintv1.ChartFilter{
		Id: "0b6c7c8e-1d5a-4c3e-8f2a-9e1b2c3d4e5f", Name: "Status", Kind: glintv1.FilterKind_FILTER_KIND_TEXT, Targets: []string{"main/where/status"},
	})
	withStatus.Sql = "SELECT count(*) AS n FROM orders WHERE created_at >= '2026-01-01' AND status = 'paid'"
	current, err := f.GetChart(ctx, connect.NewRequest(&glintv1.GetChartRequest{Id: chart.Id}))
	if err != nil {
		t.Fatal(err)
	}
	updated, err := f.UpdateChart(ctx, connect.NewRequest(&glintv1.UpdateChartRequest{Id: chart.Id, Version: current.Msg.Chart.Version, Input: withStatus}))
	if err != nil {
		t.Fatal(err)
	}
	chart = updated.Msg.Chart
	if fs := chart.Filters; len(fs) != 2 || fs[1].Kind != glintv1.FilterKind_FILTER_KIND_TEXT {
		t.Errorf("got filters %v", fs)
	}
	withStatus.Filters[1].Kind = glintv1.FilterKind_FILTER_KIND_NUMBER
	_, err = f.UpdateChart(ctx, connect.NewRequest(&glintv1.UpdateChartRequest{Id: chart.Id, Version: chart.Version, Input: withStatus}))
	if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "The filter “Status” is for numbers, and the conditions on status in the main query hold text.") {
		t.Errorf("a filter of the wrong kind gave %v", err)
	}

	bad := map[string][]*glintv1.ChartFilter{
		"an unknown kind":  {{Id: orderDate().Id, Name: "Order date", Targets: orderDate().Targets, Kind: 99}},
		"no name":          {{Id: orderDate().Id, Name: " ", Targets: orderDate().Targets}},
		"no id":            {{Name: "Order date", Targets: orderDate().Targets}},
		"no conditions":    {{Id: orderDate().Id, Name: "Order date"}},
		"shared condition": {orderDate(), {Id: "0b6c7c8e-1d5a-4c3e-8f2a-9e1b2c3d4e5f", Name: "Again", Targets: orderDate().Targets}},
	}
	for name, list := range bad {
		_, err := f.CreateChart(ctx, connect.NewRequest(&glintv1.CreateChartRequest{FolderId: folderID, Input: filtered(conn, list...)}))
		if connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

func TestRunningAChartUsesItsOwnSQLAndFilters(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	conn := f.connection(t, "Shop")
	chart := f.create(t, ada, f.myFolder(t, ada), filtered(conn, orderDate()))

	lastMonth := &glintv1.TimeRange{Range: &glintv1.TimeRange_Relative{Relative: &glintv1.RelativeRange{
		Kind: glintv1.RelativeKind_RELATIVE_KIND_PREVIOUS, Unit: glintv1.TimeUnit_TIME_UNIT_MONTH,
	}}}
	runChart := func(ctx context.Context, values ...*glintv1.ChartFilterValue) (*glintv1.RunChartResponse, error) {
		res, err := f.RunChart(ctx, connect.NewRequest(&glintv1.RunChartRequest{ChartId: chart.Id, Filters: values}))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}

	if _, err := runChart(ada, &glintv1.ChartFilterValue{FilterId: orderDate().Id, Value: &glintv1.ChartFilterValue_Time{Time: lastMonth}}); err != nil {
		t.Fatal(err)
	}
	r := f.runner.runs[len(f.runner.runs)-1]
	if r.connectionID != conn || r.sql != filteredSQL || len(r.values) != 1 ||
		r.values[0].Targets[0] != "main/where/created_at" || r.values[0].GetTime().GetRelative().Unit != glintv1.TimeUnit_TIME_UNIT_MONTH {
		t.Errorf("ran %+v", r)
	}

	// Every kind of value goes through, with the filter's name for messages.
	if _, err := runChart(ada, &glintv1.ChartFilterValue{FilterId: orderDate().Id, Value: &glintv1.ChartFilterValue_Any{Any: &glintv1.AnyValue{}}}); err != nil {
		t.Fatal(err)
	}
	r = f.runner.runs[len(f.runner.runs)-1]
	if len(r.values) != 1 || r.values[0].GetAny() == nil || r.values[0].Name != "Order date" {
		t.Errorf("ran %+v", r)
	}
	if res, err := runChart(ada, &glintv1.ChartFilterValue{FilterId: orderDate().Id}); err != nil || res.GetError().GetMessage() != "Choose a value for the filter “Order date”." {
		t.Errorf("no value gave %v, %v", res, err)
	}

	res, err := runChart(ada, &glintv1.ChartFilterValue{FilterId: "0b6c7c8e-1d5a-4c3e-8f2a-9e1b2c3d4e5f", Value: &glintv1.ChartFilterValue_Time{Time: lastMonth}})
	if err != nil || !strings.HasPrefix(res.GetError().GetMessage(), "This chart doesn't have one of the filters any more.") {
		t.Errorf("an unknown filter gave %v, %v", res, err)
	}

	// The chart is in Ada's My Folder, so Bo can't run it.
	if _, err := runChart(f.signIn(t, "bo")); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("someone else's private chart gave %v", err)
	}

	if _, err := f.pool.Exec(t.Context(), `DELETE FROM connections WHERE id = $1`, conn); err != nil {
		t.Fatal(err)
	}
	if _, err := runChart(ada); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("a chart without a database gave %v", err)
	}
}

func TestViewersNeverGetTheSQL(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	finance := f.folder(t, ada, "", "Finance")
	conn := f.connection(t, "Shop")
	in := filtered(conn, &glintv1.ChartFilter{
		Id: "0b6c7c8e-1d5a-4c3e-8f2a-9e1b2c3d4e5f", Name: "Status", Kind: glintv1.FilterKind_FILTER_KIND_TEXT, Targets: []string{"main/where/status"},
	})
	in.Sql = "SELECT count(*) AS n FROM orders WHERE status = 'paid'"
	chart := f.create(t, ada, finance, in)
	if chart.Access != glintv1.FolderAccess_FOLDER_ACCESS_ADMIN || chart.Sql == "" {
		t.Fatalf("Ada's chart: %v", chart)
	}

	if _, err := auth.NewStore(f.pool).AddUser(t.Context(), auth.Identity{Issuer: "test", Subject: "cy", Email: "cy@example.com", Name: "Cy"}, auth.RoleViewer); err != nil {
		t.Fatal(err)
	}
	cy := f.signIn(t, "cy")
	got, err := f.get(cy, chart.Id)
	if err != nil {
		t.Fatal(err)
	}
	// Finance is shared with Everyone as Editor, but Cy is a Viewer.
	if got.Sql != "" || got.Access != glintv1.FolderAccess_FOLDER_ACCESS_VIEWER || len(got.Filters) != 1 {
		t.Fatalf("Cy got %v", got)
	}

	// The filter still offers its values, from the SQL the server has.
	res, err := f.ListChartFilterValues(cy, connect.NewRequest(&glintv1.ListChartFilterValuesRequest{ChartId: chart.Id, Target: "main/where/status"}))
	if err != nil || len(res.Msg.Values) != 2 || !res.Msg.FromColumn {
		t.Fatalf("got %v, %v", res, err)
	}
	if want := (run{connectionID: conn, sql: in.Sql + " main/where/status"}); len(f.runner.listed) != 1 || f.runner.listed[0].sql != want.sql {
		t.Fatalf("listed %v", f.runner.listed)
	}
	// But only for its filters' targets.
	_, err = f.ListChartFilterValues(cy, connect.NewRequest(&glintv1.ListChartFilterValuesRequest{ChartId: chart.Id, Target: "main/where/created_at"}))
	wantCode(t, err, connect.CodeInvalidArgument)
}

func TestWithoutCanQueryTheSQLCantChange(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.signIn(t, "ben")
	finance := f.folder(t, ada, "", "Finance")
	conn := f.connection(t, "Shop")
	chart := f.create(t, ada, finance, filtered(conn))
	// Only admins can query Shop now.
	if _, err := f.pool.Exec(t.Context(), `DELETE FROM connection_grants`); err != nil {
		t.Fatal(err)
	}

	got, err := f.get(ben, chart.Id)
	if err != nil || got.CanQuery || got.Sql == "" {
		t.Fatalf("Ben got %v, %v", got, err)
	}
	// He can still change how it's drawn, and it still runs.
	redrawn := filtered(conn)
	redrawn.Name = "Orders by day"
	saved, err := f.UpdateChart(ben, connect.NewRequest(&glintv1.UpdateChartRequest{Id: chart.Id, Version: chart.Version, Input: redrawn}))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.RunChart(ben, connect.NewRequest(&glintv1.RunChartRequest{ChartId: chart.Id})); err != nil {
		t.Fatal(err)
	}
	// But not its SQL, nor make a chart with SQL of his own.
	rewritten := filtered(conn)
	rewritten.Sql = "SELECT * FROM customers"
	_, err = f.UpdateChart(ben, connect.NewRequest(&glintv1.UpdateChartRequest{Id: chart.Id, Version: saved.Msg.Chart.Version, Input: rewritten}))
	wantCode(t, err, connect.CodePermissionDenied)
	_, err = f.CreateChart(ben, connect.NewRequest(&glintv1.CreateChartRequest{FolderId: finance, Input: rewritten}))
	wantCode(t, err, connect.CodePermissionDenied)

	// Ada, an Admin, can query every connection.
	if got, err := f.get(ada, chart.Id); err != nil || !got.CanQuery {
		t.Fatalf("Ada got %v, %v", got, err)
	}
}
