package bookmarks_test

import (
	"context"
	"slices"
	"testing"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/bookmarks"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

type fixture struct {
	t        *testing.T
	pool     *pgxpool.Pool
	service  *bookmarks.Service
	ada, ben context.Context
	// Ada's, all in the folder Finance.
	folder, chart, dashboard *glintv1.BookmarkItem
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	pool, err := database.Open(t.Context(), testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(t.Context(), pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	f := &fixture{t: t, pool: pool, service: &bookmarks.Service{Store: bookmarks.NewStore(pool)}}
	user := func(name string) context.Context {
		id, err := auth.NewStore(pool).AddUser(t.Context(), auth.Identity{Issuer: "test", Subject: name, Email: name + "@example.com", Name: name}, auth.RoleEditor)
		if err != nil {
			t.Fatal(err)
		}
		return auth.WithUser(t.Context(), auth.User{ID: id, Name: name, Role: auth.RoleEditor})
	}
	f.ada, f.ben = user("Ada"), user("Ben")
	folder := f.insert(`INSERT INTO folders (name) VALUES ('Finance') RETURNING id::text`)
	f.exec(`INSERT INTO folder_grants (folder_id, user_id, level) VALUES ($1, $2, 3)`, folder, auth.CurrentUser(f.ada).ID)
	f.folder = item(glintv1.BookmarkKind_BOOKMARK_KIND_FOLDER, folder)
	f.chart = item(glintv1.BookmarkKind_BOOKMARK_KIND_CHART,
		f.insert(`INSERT INTO charts (folder_id, name, sql, config) VALUES ($1, 'Revenue', '', '{"type": "pie"}') RETURNING id::text`, folder))
	f.dashboard = item(glintv1.BookmarkKind_BOOKMARK_KIND_DASHBOARD,
		f.insert(`INSERT INTO dashboards (folder_id, name) VALUES ($1, 'Overview') RETURNING id::text`, folder))
	return f
}

func item(kind glintv1.BookmarkKind, id string) *glintv1.BookmarkItem {
	return &glintv1.BookmarkItem{Kind: kind, Id: id}
}

func (f *fixture) insert(sql string, args ...any) string {
	f.t.Helper()
	var id string
	if err := f.pool.QueryRow(f.t.Context(), sql, args...).Scan(&id); err != nil {
		f.t.Fatal(err)
	}
	return id
}

func (f *fixture) exec(sql string, args ...any) {
	f.t.Helper()
	if _, err := f.pool.Exec(f.t.Context(), sql, args...); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) add(ctx context.Context, items ...*glintv1.BookmarkItem) {
	f.t.Helper()
	for _, i := range items {
		if _, err := f.service.AddBookmark(ctx, connect.NewRequest(&glintv1.AddBookmarkRequest{Item: i})); err != nil {
			f.t.Fatal(err)
		}
	}
}

// want checks a user's bookmarks, by name.
func (f *fixture) want(ctx context.Context, names ...string) []*glintv1.Bookmark {
	f.t.Helper()
	res, err := f.service.ListBookmarks(ctx, connect.NewRequest(&glintv1.ListBookmarksRequest{}))
	if err != nil {
		f.t.Fatal(err)
	}
	var got []string
	for _, b := range res.Msg.Bookmarks {
		got = append(got, b.Name)
	}
	if !slices.Equal(got, names) {
		f.t.Fatalf("got %q, want %q", got, names)
	}
	return res.Msg.Bookmarks
}

func (f *fixture) reorder(ctx context.Context, items ...*glintv1.BookmarkItem) {
	f.t.Helper()
	if _, err := f.service.ReorderBookmarks(ctx, connect.NewRequest(&glintv1.ReorderBookmarksRequest{Items: items})); err != nil {
		f.t.Fatal(err)
	}
}

func TestBookmarks(t *testing.T) {
	f := newFixture(t)
	f.want(f.ada)
	// Adding one again changes nothing.
	f.add(f.ada, f.chart, f.dashboard, f.folder, f.chart)
	list := f.want(f.ada, "Revenue", "Overview", "Finance")
	if b := list[0]; b.ChartType != "pie" || b.FolderName != "Finance" || b.Item.Id != f.chart.Id || b.Item.Kind != f.chart.Kind {
		t.Errorf("got %v", b)
	}
	if b := list[2]; b.FolderName != "" || b.Item.Kind != f.folder.Kind {
		t.Errorf("got %v", b)
	}

	f.reorder(f.ada, f.folder, f.chart, f.dashboard)
	f.want(f.ada, "Finance", "Revenue", "Overview")

	if _, err := f.service.RemoveBookmark(f.ada, connect.NewRequest(&glintv1.RemoveBookmarkRequest{Item: f.chart})); err != nil {
		t.Fatal(err)
	}
	f.want(f.ada, "Finance", "Overview")
	// It comes back at the end, and goes with its chart.
	f.add(f.ada, f.chart)
	f.want(f.ada, "Finance", "Overview", "Revenue")
	f.exec(`DELETE FROM charts`)
	f.want(f.ada, "Finance", "Overview")
}

func TestBookmarksFollowAccess(t *testing.T) {
	f := newFixture(t)
	for _, i := range []*glintv1.BookmarkItem{f.chart, f.dashboard, f.folder, item(f.chart.Kind, f.folder.Id), item(f.chart.Kind, "nope")} {
		_, err := f.service.AddBookmark(f.ben, connect.NewRequest(&glintv1.AddBookmarkRequest{Item: i}))
		if connect.CodeOf(err) != connect.CodeNotFound {
			t.Errorf("Ben bookmarked something he can't see: %v", err)
		}
	}
	if _, err := f.service.AddBookmark(f.ben, connect.NewRequest(&glintv1.AddBookmarkRequest{})); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("got %v", err)
	}

	// Ben gets access, and bookmarks. Ada's list is her own.
	benID := auth.CurrentUser(f.ben).ID
	f.exec(`INSERT INTO folder_grants (folder_id, user_id, level) VALUES ($1, $2, 1)`, f.folder.Id, benID)
	mine := item(f.folder.Kind, f.insert(`SELECT id::text FROM folders WHERE owner_id = $1`, benID))
	f.add(f.ben, f.chart, mine, f.dashboard)
	f.want(f.ben, "Revenue", "My Folder", "Overview")
	f.want(f.ada)

	// Without access they're hidden, and keep their places for when it returns.
	f.exec(`DELETE FROM folder_grants WHERE user_id = $1`, benID)
	f.want(f.ben, "My Folder")
	f.reorder(f.ben, mine)
	f.exec(`INSERT INTO folder_grants (folder_id, user_id, level) VALUES ($1, $2, 1)`, f.folder.Id, benID)
	f.want(f.ben, "Revenue", "My Folder", "Overview")

	// Someone else's My Folder goes by their name.
	f.exec(`INSERT INTO folder_grants (folder_id, user_id, level) VALUES ($1, $2, 1)`, mine.Id, auth.CurrentUser(f.ada).ID)
	f.add(f.ada, mine)
	f.want(f.ada, "Ben’s Folder")
}

func TestAChartSharedOnItsOwnCanBeBookmarked(t *testing.T) {
	f := newFixture(t)
	f.exec(`INSERT INTO chart_grants (chart_id, user_id, level) VALUES ($1, $2, 1)`, f.chart.Id, auth.CurrentUser(f.ben).ID)
	f.add(f.ben, f.chart)
	// It's listed without its folder, which Ben can't see.
	if got := f.want(f.ben, "Revenue"); got[0].FolderName != "" {
		t.Errorf("Ben sees its folder %q", got[0].FolderName)
	}
	// Without the grant, it's hidden.
	f.exec(`DELETE FROM chart_grants`)
	f.want(f.ben)
}

func TestADashboardSharedOnItsOwnCanBeBookmarked(t *testing.T) {
	f := newFixture(t)
	f.exec(`INSERT INTO dashboard_grants (dashboard_id, user_id, level) VALUES ($1, $2, 1)`, f.dashboard.Id, auth.CurrentUser(f.ben).ID)
	f.add(f.ben, f.dashboard)
	if got := f.want(f.ben, "Overview"); got[0].FolderName != "" {
		t.Errorf("Ben sees its folder %q", got[0].FolderName)
	}
}

func TestDocumentsCanBeBookmarked(t *testing.T) {
	f := newFixture(t)
	folder := f.folder.Id
	doc := item(glintv1.BookmarkKind_BOOKMARK_KIND_DOCUMENT,
		f.insert(`INSERT INTO documents (folder_id, name) VALUES ($1, 'Why refunds rose') RETURNING id::text`, folder))
	f.add(f.ada, f.chart, doc)
	list := f.want(f.ada, "Revenue", "Why refunds rose")
	if b := list[1]; b.FolderName != "Finance" || b.ChartType != "" || b.Item.Kind != doc.Kind || b.Item.Id != doc.Id {
		t.Errorf("got %v", b)
	}
	f.reorder(f.ada, doc, f.chart)
	f.want(f.ada, "Why refunds rose", "Revenue")

	// Ben can't bookmark it until it's shared with him, and then not its folder.
	if _, err := f.service.AddBookmark(f.ben, connect.NewRequest(&glintv1.AddBookmarkRequest{Item: doc})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("Ben bookmarking a document he can't see gave %v", err)
	}
	f.exec(`INSERT INTO document_grants (document_id, user_id, level) VALUES ($1, $2, 1)`, doc.Id, auth.CurrentUser(f.ben).ID)
	f.add(f.ben, doc)
	if got := f.want(f.ben, "Why refunds rose"); got[0].FolderName != "" {
		t.Errorf("Ben sees its folder %q", got[0].FolderName)
	}
	// Deleting the document deletes its bookmarks.
	f.exec(`DELETE FROM documents WHERE id = $1`, doc.Id)
	f.want(f.ada, "Revenue")
}
