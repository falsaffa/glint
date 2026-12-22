package folders_test

import (
	"context"
	"slices"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/testdb"
)

const (
	viewer = glintv1.FolderAccess_FOLDER_ACCESS_VIEWER
	editor = glintv1.FolderAccess_FOLDER_ACCESS_EDITOR
	admin  = glintv1.FolderAccess_FOLDER_ACCESS_ADMIN
	none   = glintv1.FolderAccess_FOLDER_ACCESS_UNSPECIFIED
)

// as adds a user with a role, and returns a context for their requests.
func (f *fixture) as(t *testing.T, subject string, role auth.Role) context.Context {
	t.Helper()
	if _, err := auth.NewStore(f.pool).AddUser(t.Context(), auth.Identity{Provider: "test", Subject: subject, Email: subject + "@example.com", Name: subject}, role); err != nil {
		t.Fatal(err)
	}
	return f.signIn(t, subject)
}

func user(ctx context.Context) *glintv1.Principal {
	return &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(ctx).ID}}
}

func (f *fixture) groupOf(t *testing.T, name string, members ...context.Context) *glintv1.Principal {
	t.Helper()
	var id string
	if err := f.pool.QueryRow(t.Context(), `INSERT INTO groups (name) VALUES ($1) RETURNING id`, name).Scan(&id); err != nil {
		t.Fatal(err)
	}
	for _, m := range members {
		if _, err := f.pool.Exec(t.Context(), `INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)`, id, auth.CurrentUser(m).ID); err != nil {
			t.Fatal(err)
		}
	}
	return &glintv1.Principal{Who: &glintv1.Principal_GroupId{GroupId: id}}
}

func (f *fixture) everyoneGroup(t *testing.T) *glintv1.Principal {
	t.Helper()
	var id string
	if err := f.pool.QueryRow(t.Context(), `SELECT id FROM groups WHERE everyone`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return &glintv1.Principal{Who: &glintv1.Principal_GroupId{GroupId: id}}
}

// share adds or changes grants on a folder, keeping the others it has.
func (f *fixture) share(t *testing.T, ctx context.Context, folderID string, grants ...*glintv1.FolderGrant) error {
	t.Helper()
	current, err := f.GetFolderGrants(ctx, connect.NewRequest(&glintv1.GetFolderGrantsRequest{FolderId: folderID}))
	if err != nil {
		return err
	}
	key := func(g *glintv1.FolderGrant) string { return g.Principal.GetUserId() + "/" + g.Principal.GetGroupId() }
	var all []*glintv1.FolderGrant
	for _, g := range current.Msg.Grants {
		if !slices.ContainsFunc(grants, func(n *glintv1.FolderGrant) bool { return key(n) == key(g) }) {
			all = append(all, g)
		}
	}
	all = append(all, grants...)
	_, err = f.SetFolderGrants(ctx, connect.NewRequest(&glintv1.SetFolderGrantsRequest{FolderId: folderID, Grants: all}))
	return err
}

func grant(p *glintv1.Principal, level glintv1.FolderAccess) *glintv1.FolderGrant {
	return &glintv1.FolderGrant{Principal: p, Level: level}
}

// levels maps each folder the user is shown to their access.
func (f *fixture) levels(t *testing.T, ctx context.Context) map[string]glintv1.FolderAccess {
	t.Helper()
	out := map[string]glintv1.FolderAccess{}
	for _, folder := range f.list(t, ctx) {
		out[folder.Name] = folder.Access
	}
	return out
}

func TestAccessIsTheHighestGrantAboveCappedByRole(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada") // the first user, an Admin
	ben := f.as(t, "ben", auth.RoleEditor)
	cy := f.as(t, "cy", auth.RoleViewer)
	dee := f.as(t, "dee", auth.RoleEditor)
	analysts := f.groupOf(t, "Analysts", ben, cy)

	finance := f.create(t, ada, "", "Finance")
	payroll := f.create(t, ada, finance.Id, "Payroll")
	f.create(t, ada, payroll.Id, "2026")
	if err := f.share(t, ada, finance.Id, grant(analysts, viewer)); err != nil {
		t.Fatal(err)
	}
	if err := f.share(t, ada, payroll.Id, grant(user(ben), editor), grant(user(cy), admin)); err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		name string
		ctx  context.Context
		want map[string]glintv1.FolderAccess
	}{
		// The creator is Admin everywhere below.
		{"creator", ada, map[string]glintv1.FolderAccess{"Finance": admin, "Payroll": admin, "2026": admin}},
		// A group's Viewer, raised lower down by a grant to the user.
		{"raised lower down", ben, map[string]glintv1.FolderAccess{"Finance": viewer, "Payroll": editor, "2026": editor}},
		// A Viewer's role caps an Admin grant.
		{"capped", cy, map[string]glintv1.FolderAccess{"Finance": viewer, "Payroll": viewer, "2026": viewer}},
		{"no grant", dee, map[string]glintv1.FolderAccess{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := f.levels(t, tt.ctx)
			delete(got, "My Folder")
			for name, level := range tt.want {
				if got[name] != level {
					t.Errorf("%s: got %v, want %v", name, got[name], level)
				}
			}
			if len(got) != len(tt.want) {
				t.Errorf("sees %v", got)
			}
		})
	}

	// Everyone reaches every user, new ones included.
	if err := f.share(t, ada, finance.Id, grant(f.everyoneGroup(t), viewer)); err != nil {
		t.Fatal(err)
	}
	if got := f.levels(t, f.as(t, "eve", auth.RoleEditor)); got["2026"] != viewer {
		t.Errorf("Everyone: %v", got)
	}
}

func TestAGrantLowerDownNeverTakesAccessAway(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	finance := f.create(t, ada, "", "Finance")
	payroll := f.create(t, ada, finance.Id, "Payroll")
	if err := f.share(t, ada, finance.Id, grant(user(ben), editor)); err != nil {
		t.Fatal(err)
	}
	if err := f.share(t, ada, payroll.Id, grant(user(ben), viewer)); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("lowering: %v", err)
	}
	res, err := f.GetFolderGrants(ada, connect.NewRequest(&glintv1.GetFolderGrantsRequest{FolderId: payroll.Id}))
	if err != nil {
		t.Fatal(err)
	}
	inherited := res.Msg.Inherited
	if len(inherited) != 2 || inherited[0].FolderName != "Finance" {
		t.Fatalf("inherited %v", inherited)
	}
}

func TestEachActionNeedsItsAccess(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	cy := f.as(t, "cy", auth.RoleViewer)
	finance := f.create(t, ada, "", "Finance")
	payroll := f.create(t, ada, finance.Id, "Payroll")
	other := f.create(t, ada, "", "Other")
	if err := f.share(t, ada, finance.Id, grant(user(ben), viewer), grant(user(cy), editor)); err != nil {
		t.Fatal(err)
	}
	if err := f.share(t, ada, other.Id, grant(user(ben), editor)); err != nil {
		t.Fatal(err)
	}

	call := map[string]func(ctx context.Context) error{
		"create in Finance": func(ctx context.Context) error {
			_, err := f.CreateFolder(ctx, connect.NewRequest(&glintv1.CreateFolderRequest{ParentId: finance.Id, Name: "New"}))
			return err
		},
		"rename Payroll": func(ctx context.Context) error {
			_, err := f.RenameFolder(ctx, connect.NewRequest(&glintv1.RenameFolderRequest{Id: payroll.Id, Name: "Pay"}))
			return err
		},
		"move Payroll into Other": func(ctx context.Context) error {
			_, err := f.MoveFolder(ctx, connect.NewRequest(&glintv1.MoveFolderRequest{Id: payroll.Id, ParentId: other.Id}))
			return err
		},
		"delete Payroll": func(ctx context.Context) error {
			_, err := f.DeleteFolder(ctx, connect.NewRequest(&glintv1.DeleteFolderRequest{Id: payroll.Id}))
			return err
		},
		"delete Finance": func(ctx context.Context) error {
			_, err := f.DeleteFolder(ctx, connect.NewRequest(&glintv1.DeleteFolderRequest{Id: finance.Id}))
			return err
		},
		"share Finance": func(ctx context.Context) error {
			_, err := f.GetFolderGrants(ctx, connect.NewRequest(&glintv1.GetFolderGrantsRequest{FolderId: finance.Id}))
			return err
		},
	}
	// Ben views Finance; Cy is granted Editor but is a Viewer.
	for name, run := range call {
		for who, ctx := range map[string]context.Context{"ben": ben, "cy": cy} {
			if err := run(ctx); connect.CodeOf(err) != connect.CodePermissionDenied {
				t.Errorf("%s as %s: %v", name, who, err)
			}
		}
	}

	// With Editor, Ben creates and deletes inside, but can't rename or move.
	if err := f.share(t, ada, finance.Id, grant(user(ben), editor)); err != nil {
		t.Fatal(err)
	}
	if err := call["create in Finance"](ben); err != nil {
		t.Errorf("create: %v", err)
	}
	for _, name := range []string{"rename Payroll", "move Payroll into Other", "delete Finance"} {
		if err := call[name](ben); connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("%s: %v", name, err)
		}
	}
	// With Admin on Payroll and Editor on Other, he moves it.
	if err := f.share(t, ada, payroll.Id, grant(user(ben), admin)); err != nil {
		t.Fatal(err)
	}
	if err := call["move Payroll into Other"](ben); err != nil {
		t.Errorf("move: %v", err)
	}
	if err := call["delete Payroll"](ben); err != nil {
		t.Errorf("delete: %v", err)
	}
}

func TestTheTopLevelSetting(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	cy := f.as(t, "cy", auth.RoleViewer)
	create := func(ctx context.Context, name string) error {
		_, err := f.CreateFolder(ctx, connect.NewRequest(&glintv1.CreateFolderRequest{Name: name}))
		return err
	}
	if err := create(ben, "Ben's"); err != nil {
		t.Fatalf("editors by default: %v", err)
	}
	if err := create(cy, "Cy's"); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("a viewer: %v", err)
	}
	// A folder at the top is seen only by those granted it, starting with its creator.
	if got := f.levels(t, ada); len(got) != 1 {
		t.Fatalf("Ada sees %v", got)
	}
	if _, err := f.pool.Exec(t.Context(), `UPDATE settings SET top_level_folders = 'admins'`); err != nil {
		t.Fatal(err)
	}
	if err := create(ben, "Again"); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("admins only: %v", err)
	}
	res, err := f.ListFolders(ben, connect.NewRequest(&glintv1.ListFoldersRequest{}))
	if err != nil || res.Msg.CanCreateTopLevel {
		t.Fatalf("got %v, %v", res, err)
	}
	if err := create(ada, "Ada's"); err != nil {
		t.Fatal(err)
	}
	// Nor can Ben move a folder there.
	mine := f.create(t, ben, f.myFolder(t, ben).Id, "Drafts")
	if _, err := f.MoveFolder(ben, connect.NewRequest(&glintv1.MoveFolderRequest{Id: mine.Id})); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("move to the top: %v", err)
	}
}

func TestSharingAMyFolder(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	mine := f.myFolder(t, ada)
	if err := f.share(t, ada, mine.Id, grant(user(ben), admin)); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("as Admin: %v", err)
	}
	if err := f.share(t, ada, mine.Id, grant(user(ben), editor)); err != nil {
		t.Fatal(err)
	}
	if got := f.levels(t, ben); got["ada’s Folder"] != editor {
		t.Fatalf("Ben sees %v", got)
	}
	// Ben creates Q3 in it: he's its Admin, and so is Ada, the owner.
	var shared *glintv1.Folder
	for _, folder := range f.list(t, ben) {
		if folder.SharedMyFolder {
			shared = folder
		}
	}
	q3 := f.create(t, ben, shared.Id, "Q3")
	if q3.Access != admin || q3.Private {
		t.Fatalf("Ben's Q3: %v", q3)
	}
	if got := f.levels(t, ada); got["Q3"] != admin {
		t.Fatalf("Ada sees %v", got)
	}
	res, err := f.GetFolderGrants(ben, connect.NewRequest(&glintv1.GetFolderGrantsRequest{FolderId: q3.Id}))
	if err != nil || res.Msg.Owner.GetUserId() != auth.CurrentUser(ada).ID {
		t.Fatalf("got %v, %v", res, err)
	}
	// Either can share Q3 at any level.
	cy := f.as(t, "cy", auth.RoleEditor)
	if err := f.share(t, ben, q3.Id, grant(user(cy), admin)); err != nil {
		t.Fatal(err)
	}
}

func TestAViewersOwnMyFolderIsHidden(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	cy := f.as(t, "cy", auth.RoleViewer)
	finance := f.create(t, ada, "", "Finance")
	if err := f.share(t, ada, finance.Id, grant(user(cy), viewer)); err != nil {
		t.Fatal(err)
	}
	if got := names(f.list(t, cy)); !slices.Equal(got, []string{"Finance"}) {
		t.Fatalf("Cy sees %v", got)
	}
}

func TestFoldersOnTheWayShowNothingElse(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	finance := f.create(t, ada, "", "Finance")
	payroll := f.create(t, ada, finance.Id, "Payroll")
	f.create(t, ada, finance.Id, "Budgets")
	if err := f.share(t, ada, payroll.Id, grant(user(ben), viewer)); err != nil {
		t.Fatal(err)
	}
	got := f.levels(t, ben)
	if got["Finance"] != none || got["Payroll"] != viewer || len(got) != 3 {
		t.Fatalf("Ben sees %v", got)
	}
	// Finance itself is still out of reach.
	if _, err := f.RenameFolder(ben, connect.NewRequest(&glintv1.RenameFolderRequest{Id: finance.Id, Name: "Mine"})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("got %v", err)
	}
}

func TestPreviewMoveSaysWhoGainsAndLoses(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	finance := f.create(t, ada, "", "Finance")
	testdb.ShareWithEveryone(t, f.pool, finance.Id, testdb.Viewer)
	drafts := f.create(t, ada, f.myFolder(t, ada).Id, "Drafts")
	if err := f.share(t, ada, drafts.Id, grant(user(ben), editor)); err != nil {
		t.Fatal(err)
	}
	res, err := f.PreviewMove(ada, connect.NewRequest(&glintv1.PreviewMoveRequest{
		FolderId: drafts.Id, FromFolderId: f.myFolder(t, ada).Id, ToFolderId: finance.Id,
	}))
	if err != nil {
		t.Fatal(err)
	}
	changes := map[string]string{}
	for _, c := range res.Msg.Changes {
		changes[c.Principal.Name] = c.Before.String() + ">" + c.After.String()
	}
	// Everyone gains Viewer. Ada keeps Admin, as its creator, though she no
	// longer owns it. Ben keeps his own grant.
	want := map[string]string{"Everyone": "FOLDER_ACCESS_UNSPECIFIED>FOLDER_ACCESS_VIEWER"}
	if len(changes) != len(want) || changes["Everyone"] != want["Everyone"] {
		t.Fatalf("got %v", changes)
	}
}

func TestSearchPrincipals(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	f.as(t, "benjamin", auth.RoleEditor)
	f.groupOf(t, "Benchmarks")
	res, err := f.SearchPrincipals(ada, connect.NewRequest(&glintv1.SearchPrincipalsRequest{Query: "BEN"}))
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, p := range res.Msg.Principals {
		got = append(got, p.Name)
	}
	if !slices.Equal(got, []string{"Benchmarks", "benjamin"}) {
		t.Fatalf("got %v", got)
	}
	// LIKE's wildcards match only themselves.
	res, err = f.SearchPrincipals(ada, connect.NewRequest(&glintv1.SearchPrincipalsRequest{Query: "%"}))
	if err != nil || len(res.Msg.Principals) != 0 {
		t.Fatalf("got %v, %v", res, err)
	}
}
