package folders_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

type fixture struct {
	*folders.Service
	pool *pgxpool.Pool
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
	return &fixture{Service: &folders.Service{Store: folders.NewStore(pool)}, pool: pool}
}

// signIn adds a user the way signing in does, and returns a context for their requests.
func (f *fixture) signIn(t *testing.T, subject string) context.Context {
	t.Helper()
	store := auth.NewStore(f.pool)
	id := auth.Identity{Provider: "test", Subject: subject, Email: subject + "@example.com", Name: subject}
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

func (f *fixture) list(t *testing.T, ctx context.Context) []*glintv1.Folder {
	t.Helper()
	res, err := f.ListFolders(ctx, connect.NewRequest(&glintv1.ListFoldersRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Folders
}

func (f *fixture) myFolder(t *testing.T, ctx context.Context) *glintv1.Folder {
	t.Helper()
	i := slices.IndexFunc(f.list(t, ctx), func(folder *glintv1.Folder) bool { return folder.MyFolder })
	if i < 0 {
		t.Fatal("no My Folder")
	}
	return f.list(t, ctx)[i]
}

func (f *fixture) create(t *testing.T, ctx context.Context, parentID, name string) *glintv1.Folder {
	t.Helper()
	res, err := f.CreateFolder(ctx, connect.NewRequest(&glintv1.CreateFolderRequest{ParentId: parentID, Name: name}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Folder
}

func names(list []*glintv1.Folder) []string {
	var out []string
	for _, f := range list {
		out = append(out, f.Name)
	}
	slices.Sort(out)
	return out
}

func codeOf(err error) connect.Code {
	if err == nil {
		return 0
	}
	return connect.CodeOf(err)
}

func TestMyFolderIsPrivate(t *testing.T) {
	f := newFixture(t)
	ada, bob := f.signIn(t, "ada"), f.signIn(t, "bob")
	mine := f.myFolder(t, ada)
	drafts := f.create(t, ada, mine.Id, "Drafts")
	if !drafts.Private || drafts.ParentId != mine.Id {
		t.Fatalf("drafts: %v", drafts)
	}
	finance := f.create(t, ada, "", "Finance")
	testdb.ShareWithEveryone(t, f.pool, finance.Id, testdb.Editor)

	if got := names(f.list(t, bob)); !slices.Equal(got, []string{"Finance", "My Folder"}) {
		t.Errorf("Bob sees %v", got)
	}
	// To Bob, Ada's folders don't exist.
	for name, call := range map[string]func() error{
		"create": func() error {
			_, err := f.CreateFolder(bob, connect.NewRequest(&glintv1.CreateFolderRequest{ParentId: drafts.Id, Name: "Mine now"}))
			return err
		},
		"rename": func() error {
			_, err := f.RenameFolder(bob, connect.NewRequest(&glintv1.RenameFolderRequest{Id: drafts.Id, Name: "Mine now"}))
			return err
		},
		"move": func() error {
			_, err := f.MoveFolder(bob, connect.NewRequest(&glintv1.MoveFolderRequest{Id: drafts.Id}))
			return err
		},
		"delete": func() error {
			_, err := f.DeleteFolder(bob, connect.NewRequest(&glintv1.DeleteFolderRequest{Id: drafts.Id}))
			return err
		},
	} {
		if code := codeOf(call()); code != connect.CodeNotFound {
			t.Errorf("%s: got %v", name, code)
		}
	}
}

func TestEveryoneGetsOneMyFolder(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	f.signIn(t, "ada")
	var count int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM folders WHERE my_folder`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 || f.myFolder(t, ada).Name != "My Folder" {
		t.Fatalf("got %d My Folders", count)
	}
	mine := f.myFolder(t, ada)
	if _, err := f.RenameFolder(ada, connect.NewRequest(&glintv1.RenameFolderRequest{Id: mine.Id, Name: "Old"})); codeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("rename: %v", err)
	}
	if _, err := f.MoveFolder(ada, connect.NewRequest(&glintv1.MoveFolderRequest{Id: mine.Id})); codeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("move: %v", err)
	}
	if _, err := f.DeleteFolder(ada, connect.NewRequest(&glintv1.DeleteFolderRequest{Id: mine.Id})); codeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("delete: %v", err)
	}
}

func TestNamesAreUniqueAmongNeighbors(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	finance := f.create(t, ada, "", "Finance")
	revenue := f.create(t, ada, finance.Id, "Revenue")
	f.create(t, ada, revenue.Id, "Revenue") // a different place
	f.create(t, ada, f.myFolder(t, ada).Id, "Finance")

	for _, try := range []struct{ parent, name string }{{"", "finance"}, {finance.Id, " REVENUE "}} {
		_, err := f.CreateFolder(ada, connect.NewRequest(&glintv1.CreateFolderRequest{ParentId: try.parent, Name: try.name}))
		if codeOf(err) != connect.CodeAlreadyExists {
			t.Errorf("%q: %v", try.name, err)
		}
	}
	for _, name := range []string{"", "   ", "a\nb", strings.Repeat("a", 101)} {
		_, err := f.CreateFolder(ada, connect.NewRequest(&glintv1.CreateFolderRequest{Name: name}))
		if codeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("%q: %v", name, err)
		}
	}
	renamed, err := f.RenameFolder(ada, connect.NewRequest(&glintv1.RenameFolderRequest{Id: revenue.Id, Name: "  Income "}))
	if err != nil || renamed.Msg.Folder.Name != "Income" {
		t.Fatalf("rename: %v %v", renamed, err)
	}
}

func TestMovingAFolder(t *testing.T) {
	f := newFixture(t)
	ada, bob := f.signIn(t, "ada"), f.signIn(t, "bob")
	mine := f.myFolder(t, ada)
	drafts := f.create(t, ada, mine.Id, "Drafts")
	inner := f.create(t, ada, drafts.Id, "Inner")
	finance := f.create(t, ada, "", "Finance")
	testdb.ShareWithEveryone(t, f.pool, finance.Id, testdb.Admin)

	move := func(ctx context.Context, id, parent string) (*glintv1.Folder, error) {
		res, err := f.MoveFolder(ctx, connect.NewRequest(&glintv1.MoveFolderRequest{Id: id, ParentId: parent}))
		if err != nil {
			return nil, err
		}
		return res.Msg.Folder, nil
	}
	for _, into := range []string{drafts.Id, inner.Id} {
		if _, err := move(ada, drafts.Id, into); codeOf(err) != connect.CodeFailedPrecondition {
			t.Errorf("into itself: %v", err)
		}
	}

	// Out of My Folder: now everyone sees it and what's inside.
	moved, err := move(ada, drafts.Id, finance.Id)
	if err != nil || moved.Private || moved.ParentId != finance.Id {
		t.Fatalf("move out: %v %v", moved, err)
	}
	if got := names(f.list(t, bob)); !slices.Equal(got, []string{"Drafts", "Finance", "Inner", "My Folder"}) {
		t.Errorf("Bob sees %v", got)
	}

	// Into Bob's My Folder: Bob is its Admin, as the owner. Everyone loses
	// access, but Ada keeps hers, as Drafts' creator, so she sees it on the
	// way through Bob's Folder.
	if moved, err = move(bob, drafts.Id, f.myFolder(t, bob).Id); err != nil || !moved.Private {
		t.Fatalf("into Bob's: %v %v", moved, err)
	}
	if got := names(f.list(t, ada)); !slices.Equal(got, []string{"Drafts", "Finance", "Inner", "My Folder", "bob’s Folder"}) {
		t.Errorf("Ada sees %v", got)
	}

	// A name that's taken where it lands.
	f.create(t, bob, "", "Drafts")
	if _, err := move(bob, drafts.Id, ""); codeOf(err) != connect.CodeAlreadyExists {
		t.Errorf("name taken: %v", err)
	}
}

func TestOnlyEmptyFoldersCanBeDeleted(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	finance := f.create(t, ada, "", "Finance")
	revenue := f.create(t, ada, finance.Id, "Revenue")
	if _, err := f.DeleteFolder(ada, connect.NewRequest(&glintv1.DeleteFolderRequest{Id: finance.Id})); codeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("not empty: %v", err)
	}
	for _, id := range []string{revenue.Id, finance.Id} {
		if _, err := f.DeleteFolder(ada, connect.NewRequest(&glintv1.DeleteFolderRequest{Id: id})); err != nil {
			t.Fatal(err)
		}
	}
	if got := names(f.list(t, ada)); !slices.Equal(got, []string{"My Folder"}) {
		t.Errorf("left: %v", got)
	}
}
