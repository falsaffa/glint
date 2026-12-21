package charts_test

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

type fixture struct {
	*charts.Service
	folders *folders.Service
	pool    *pgxpool.Pool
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
	return &fixture{
		Service: &charts.Service{Store: charts.NewStore(pool)},
		folders: &folders.Service{Store: folders.NewStore(pool)},
		pool:    pool,
	}
}

func (f *fixture) signIn(t *testing.T, subject string) context.Context {
	t.Helper()
	store := auth.NewStore(f.pool)
	token, err := store.SignIn(t.Context(), auth.Identity{Provider: "test", Subject: subject, Email: subject + "@example.com", Name: subject})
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
	return res.Msg.Folder.Id
}

// connection adds a connection row directly. Charts only refer to it.
func (f *fixture) connection(t *testing.T, name string) string {
	t.Helper()
	var id string
	err := f.pool.QueryRow(t.Context(), `
		INSERT INTO connections (id, name, host, port, database_name, username, password_encrypted, ssl_mode)
		VALUES (gen_random_uuid(), $1, 'db', 5432, 'shop', 'reader', '\x00', 'disable') RETURNING id`, name).Scan(&id)
	if err != nil {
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

	// Moving the folder out of My Folder shares the chart in it.
	if _, err := f.folders.MoveFolder(ada, connect.NewRequest(&glintv1.MoveFolderRequest{Id: drafts})); err != nil {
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
