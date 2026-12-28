package charts_test

import (
	"context"
	"testing"
	"time"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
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
	id := auth.Identity{Issuer: "test", Subject: subject, Email: subject + "@example.com", Name: subject}
	if _, err := auth.NewStore(f.pool).AddUser(t.Context(), id, role); err != nil {
		t.Fatal(err)
	}
	return f.signIn(t, subject)
}

func person(ctx context.Context) *glintv1.Principal {
	return &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(ctx).ID}}
}

func to(p *glintv1.Principal, level glintv1.FolderAccess) *glintv1.FolderGrant {
	return &glintv1.FolderGrant{Principal: p, Level: level}
}

func (f *fixture) sharing(t *testing.T, ctx context.Context, chartID string) *glintv1.ItemSharing {
	t.Helper()
	res, err := f.GetChartGrants(ctx, connect.NewRequest(&glintv1.GetChartGrantsRequest{ChartId: chartID}))
	if err != nil {
		t.Fatal(err)
	}
	return res.Msg.Sharing
}

// share adds or changes grants on a chart, keeping the others it has.
func (f *fixture) share(t *testing.T, ctx context.Context, chartID string, grants ...*glintv1.FolderGrant) error {
	t.Helper()
	res, err := f.GetChartGrants(ctx, connect.NewRequest(&glintv1.GetChartGrantsRequest{ChartId: chartID}))
	if err != nil {
		return err
	}
	key := func(g *glintv1.FolderGrant) string { return g.Principal.GetUserId() + "/" + g.Principal.GetGroupId() }
	changed := map[string]bool{}
	for _, g := range grants {
		changed[key(g)] = true
	}
	var all []*glintv1.FolderGrant
	for _, g := range res.Msg.Sharing.Grants {
		if !changed[key(g)] {
			all = append(all, g)
		}
	}
	all = append(all, grants...)
	return f.setGrants(ctx, chartID, all...)
}

func (f *fixture) setGrants(ctx context.Context, chartID string, grants ...*glintv1.FolderGrant) error {
	_, err := f.SetChartGrants(ctx, connect.NewRequest(&glintv1.SetChartGrantsRequest{ChartId: chartID, Grants: grants}))
	return err
}

func (f *fixture) update(ctx context.Context, c *glintv1.Chart, name string) error {
	_, err := f.UpdateChart(ctx, connect.NewRequest(&glintv1.UpdateChartRequest{Id: c.Id, Version: c.Version, Input: input(name)}))
	return err
}

func (f *fixture) move(ctx context.Context, chartID, folderID string) error {
	_, err := f.MoveChart(ctx, connect.NewRequest(&glintv1.MoveChartRequest{Id: chartID, FolderId: folderID}))
	return err
}

func (f *fixture) remove(ctx context.Context, chartID string) error {
	_, err := f.DeleteChart(ctx, connect.NewRequest(&glintv1.DeleteChartRequest{Id: chartID}))
	return err
}

func TestAChartSharedAsViewer(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	cy := f.as(t, "cy", auth.RoleEditor)
	in := input("Revenue")
	in.ConnectionId = f.connection(t, "Shop")
	chart := f.create(t, ada, f.myFolder(t, ada), in)

	if _, err := f.get(ben, chart.Id); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("before sharing, Ben got %v", err)
	}
	if err := f.share(t, ada, chart.Id, to(person(ben), viewer)); err != nil {
		t.Fatal(err)
	}
	got, err := f.get(ben, chart.Id)
	if err != nil {
		t.Fatal(err)
	}
	// He has the chart, and learns nothing about Ada's My Folder.
	if got.Access != viewer || got.FolderAccess != none || got.FolderId != "" {
		t.Errorf("Ben sees access %v, folder %v %q", got.Access, got.FolderAccess, got.FolderId)
	}
	if _, err := f.RunChart(ben, connect.NewRequest(&glintv1.RunChartRequest{ChartId: chart.Id})); err != nil {
		t.Errorf("running it: %v", err)
	}

	wantCode(t, f.update(ben, chart, "Mine"), connect.CodePermissionDenied)
	wantCode(t, f.move(ben, chart.Id, f.myFolder(t, ben)), connect.CodePermissionDenied)
	wantCode(t, f.remove(ben, chart.Id), connect.CodePermissionDenied)

	// He can share it on, but only as Viewer.
	if s := f.sharing(t, ben, chart.Id); s.CanGrant != viewer {
		t.Errorf("Ben can grant %v", s.CanGrant)
	}
	wantCode(t, f.share(t, ben, chart.Id, to(person(cy), editor)), connect.CodePermissionDenied)
	if err := f.share(t, ben, chart.Id, to(person(cy), viewer)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.get(cy, chart.Id); err != nil {
		t.Errorf("Cy, shared by Ben: %v", err)
	}
}

func TestAChartSharedAsEditor(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	cy := f.as(t, "cy", auth.RoleEditor)
	chart := f.create(t, ada, f.myFolder(t, ada), input("Revenue"))
	if err := f.share(t, ada, chart.Id, to(person(ben), editor)); err != nil {
		t.Fatal(err)
	}

	if err := f.update(ben, chart, "Revenue by month"); err != nil {
		t.Fatalf("changing it: %v", err)
	}
	got, err := f.get(ben, chart.Id)
	if err != nil {
		t.Fatal(err)
	}
	if got.Access != editor || got.Query == "" {
		t.Errorf("Ben sees access %v, SQL %q", got.Access, got.Query)
	}
	// Moving and deleting need the folder.
	wantCode(t, f.move(ben, chart.Id, f.myFolder(t, ben)), connect.CodePermissionDenied)
	wantCode(t, f.remove(ben, chart.Id), connect.CodePermissionDenied)

	if err := f.share(t, ben, chart.Id, to(person(cy), editor)); err != nil {
		t.Fatalf("sharing as Editor: %v", err)
	}
	wantCode(t, f.share(t, ben, chart.Id, to(person(cy), admin)), connect.CodeInvalidArgument)
}

func TestAViewerRoleCapsAChartGrant(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	cy := f.as(t, "cy", auth.RoleViewer)
	dee := f.as(t, "dee", auth.RoleEditor)
	chart := f.create(t, ada, f.myFolder(t, ada), input("Revenue"))
	if err := f.share(t, ada, chart.Id, to(person(cy), editor)); err != nil {
		t.Fatal(err)
	}
	got, err := f.get(cy, chart.Id)
	if err != nil {
		t.Fatal(err)
	}
	if got.Access != viewer || got.Query != "" {
		t.Errorf("Cy sees access %v, SQL %q", got.Access, got.Query)
	}
	wantCode(t, f.update(cy, chart, "Mine"), connect.CodePermissionDenied)
	wantCode(t, f.share(t, cy, chart.Id, to(person(dee), editor)), connect.CodePermissionDenied)
	if err := f.share(t, cy, chart.Id, to(person(dee), viewer)); err != nil {
		t.Errorf("sharing as Viewer: %v", err)
	}
}

func TestNobodyChangesAGrantAboveTheirOwn(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	cy := f.as(t, "cy", auth.RoleEditor)
	dee := f.as(t, "dee", auth.RoleEditor)
	chart := f.create(t, ada, f.myFolder(t, ada), input("Revenue"))
	if err := f.share(t, ada, chart.Id, to(person(ben), viewer), to(person(cy), editor), to(person(dee), viewer)); err != nil {
		t.Fatal(err)
	}

	// Ben, a Viewer of it, can't remove or lower Cy's Editor grant.
	wantCode(t, f.setGrants(ben, chart.Id, to(person(ben), viewer), to(person(dee), viewer)), connect.CodePermissionDenied)
	wantCode(t, f.share(t, ben, chart.Id, to(person(cy), viewer)), connect.CodePermissionDenied)
	// He can remove Dee's Viewer grant, and the Editor grant stays as it was.
	if err := f.setGrants(ben, chart.Id, to(person(ben), viewer), to(person(cy), editor)); err != nil {
		t.Fatalf("removing Dee: %v", err)
	}
	if _, err := f.get(dee, chart.Id); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("Dee after being removed: %v", err)
	}
}

func TestAChartGrantAddsToItsFolder(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	finance := f.folder(t, ada, f.myFolder(t, ada), "Finance")
	chart := f.create(t, ada, finance, input("Revenue"))
	if _, err := f.folders.SetFolderGrants(ada, connect.NewRequest(&glintv1.SetFolderGrantsRequest{
		FolderId: finance, Grants: []*glintv1.FolderGrant{to(person(ben), viewer)},
	})); err != nil {
		t.Fatal(err)
	}
	if err := f.share(t, ada, chart.Id, to(person(ben), editor)); err != nil {
		t.Fatal(err)
	}
	got, err := f.get(ben, chart.Id)
	if err != nil {
		t.Fatal(err)
	}
	if got.Access != editor || got.FolderAccess != viewer || got.FolderId != finance {
		t.Errorf("Ben sees access %v, folder %v %q", got.Access, got.FolderAccess, got.FolderId)
	}
	// The folder's own people show, and Ada as its owner's Admin.
	s := f.sharing(t, ada, chart.Id)
	if len(s.FromFolder) != 2 || s.CanGrant != editor {
		t.Errorf("from the folder %v, Ada can grant %v", s.FromFolder, s.CanGrant)
	}
	// A grant to Ada adds nothing, since she owns the My Folder it's in.
	if err := f.share(t, ada, chart.Id, to(person(ada), viewer)); err != nil {
		t.Fatal(err)
	}
	if s := f.sharing(t, ada, chart.Id); len(s.Grants) != 1 {
		t.Errorf("grants after adding the owner: %v", s.Grants)
	}
}

func TestAChartGrantCantBeBelowItsFolder(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	finance := f.folder(t, ada, f.myFolder(t, ada), "Finance")
	chart := f.create(t, ada, finance, input("Revenue"))
	if _, err := f.folders.SetFolderGrants(ada, connect.NewRequest(&glintv1.SetFolderGrantsRequest{
		FolderId: finance, Grants: []*glintv1.FolderGrant{to(person(ben), editor)},
	})); err != nil {
		t.Fatal(err)
	}
	wantCode(t, f.share(t, ada, chart.Id, to(person(ben), viewer)), connect.CodeInvalidArgument)
}

func TestGroupsAndEveryoneShareCharts(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	cy := f.as(t, "cy", auth.RoleEditor)
	chart := f.create(t, ada, f.myFolder(t, ada), input("Revenue"))

	var analysts, everyone string
	if err := f.pool.QueryRow(t.Context(), `INSERT INTO groups (name) VALUES ('Analysts') RETURNING id`).Scan(&analysts); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(t.Context(), `INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)`, analysts, auth.CurrentUser(ben).ID); err != nil {
		t.Fatal(err)
	}
	if err := f.pool.QueryRow(t.Context(), `SELECT id FROM groups WHERE everyone`).Scan(&everyone); err != nil {
		t.Fatal(err)
	}
	group := func(id string) *glintv1.Principal {
		return &glintv1.Principal{Who: &glintv1.Principal_GroupId{GroupId: id}}
	}

	if err := f.share(t, ada, chart.Id, to(group(analysts), editor)); err != nil {
		t.Fatal(err)
	}
	if got, err := f.get(ben, chart.Id); err != nil || got.Access != editor {
		t.Errorf("Ben, through Analysts: %v, %v", got, err)
	}
	if _, err := f.get(cy, chart.Id); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("Cy, in no group: %v", err)
	}
	if err := f.share(t, ada, chart.Id, to(group(everyone), viewer)); err != nil {
		t.Fatal(err)
	}
	if got, err := f.get(cy, chart.Id); err != nil || got.Access != viewer {
		t.Errorf("Cy, through Everyone: %v, %v", got, err)
	}
}

func TestChartGrantsGoWithTheChart(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	mine := f.myFolder(t, ada)
	other := f.folder(t, ada, mine, "Team")
	chart := f.create(t, ada, mine, input("Revenue"))
	if err := f.share(t, ada, chart.Id, to(person(ben), viewer)); err != nil {
		t.Fatal(err)
	}
	var shared time.Time
	if err := f.pool.QueryRow(t.Context(), `SELECT created_at FROM chart_grants WHERE chart_id = $1`, chart.Id).Scan(&shared); err != nil {
		t.Fatal(err)
	}

	// Ben can view Team, so moving it there changes nothing for him: he has
	// the chart already. Without its own grant, he'd gain access.
	if _, err := f.folders.SetFolderGrants(ada, connect.NewRequest(&glintv1.SetFolderGrantsRequest{
		FolderId: other, Grants: []*glintv1.FolderGrant{to(person(ben), viewer)},
	})); err != nil {
		t.Fatal(err)
	}
	res, err := f.folders.PreviewMove(ada, connect.NewRequest(&glintv1.PreviewMoveRequest{ChartId: chart.Id, FromFolderId: mine, ToFolderId: other}))
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Msg.Changes) != 0 {
		t.Errorf("moving it changes %v", res.Msg.Changes)
	}
	// Someone who can't open the chart can't preview its grants.
	if _, err := f.folders.PreviewMove(ben, connect.NewRequest(&glintv1.PreviewMoveRequest{ChartId: f.create(t, ada, mine, input("Private")).Id})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("previewing a chart he can't open: %v", err)
	}

	if err := f.move(ada, chart.Id, other); err != nil {
		t.Fatal(err)
	}
	if _, err := f.get(ben, chart.Id); err != nil {
		t.Errorf("Ben after the move: %v", err)
	}
	// Raising the grant keeps its date, so it stays where it was in Shared with me.
	if err := f.share(t, ada, chart.Id, to(person(ben), editor)); err != nil {
		t.Fatal(err)
	}
	var after time.Time
	if err := f.pool.QueryRow(t.Context(), `SELECT created_at FROM chart_grants WHERE chart_id = $1`, chart.Id).Scan(&after); err != nil {
		t.Fatal(err)
	}
	if !after.Equal(shared) {
		t.Errorf("the grant's date went from %v to %v", shared, after)
	}

	if err := f.remove(ada, chart.Id); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM chart_grants`).Scan(&left); err != nil || left != 0 {
		t.Errorf("%d grants left after deleting, %v", left, err)
	}
}
