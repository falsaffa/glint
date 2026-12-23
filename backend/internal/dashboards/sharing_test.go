package dashboards_test

import (
	"context"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

const (
	viewer = glintv1.FolderAccess_FOLDER_ACCESS_VIEWER
	editor = glintv1.FolderAccess_FOLDER_ACCESS_EDITOR
	none   = glintv1.FolderAccess_FOLDER_ACCESS_UNSPECIFIED
)

func (f *fixture) as(t *testing.T, subject string, role auth.Role) context.Context {
	t.Helper()
	id := auth.Identity{Provider: "test", Subject: subject, Email: subject + "@example.com", Name: subject}
	if _, err := auth.NewStore(f.pool).AddUser(t.Context(), id, role); err != nil {
		t.Fatal(err)
	}
	return f.signIn(t, subject)
}

func person(ctx context.Context) *glintv1.Principal {
	return &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(ctx).ID}}
}

func (f *fixture) setGrants(ctx context.Context, id string, grants ...*glintv1.FolderGrant) error {
	_, err := f.SetDashboardGrants(ctx, connect.NewRequest(&glintv1.SetDashboardGrantsRequest{DashboardId: id, Grants: grants}))
	return err
}

func (f *fixture) open(ctx context.Context, id string) (*glintv1.Dashboard, error) {
	res, err := f.GetDashboard(ctx, connect.NewRequest(&glintv1.GetDashboardRequest{Id: id}))
	if err != nil {
		return nil, err
	}
	return res.Msg.Dashboard, nil
}

func TestADashboardSharedOnItsOwn(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	cy := f.as(t, "cy", auth.RoleEditor)
	shop := f.connection(t, "Shop")
	d := f.create(t, ada, f.myFolder(t, ada), &glintv1.DashboardInput{
		Name: "Sales", Charts: []*glintv1.DashboardChart{chart("Revenue", shop, 0, 0, 8, 6)},
	})

	if _, err := f.open(ben, d.Id); code(err) != connect.CodeNotFound {
		t.Fatalf("before sharing, Ben got %v", err)
	}
	if err := f.setGrants(ada, d.Id, &glintv1.FolderGrant{Principal: person(ben), Level: viewer}); err != nil {
		t.Fatal(err)
	}
	got, err := f.open(ben, d.Id)
	if err != nil {
		t.Fatal(err)
	}
	if got.Access != viewer || got.FolderAccess != none || got.FolderId != "" {
		t.Errorf("Ben sees access %v, folder %v %q", got.Access, got.FolderAccess, got.FolderId)
	}
	// The dashboard's charts come with it.
	if _, err := f.RunDashboardChart(ben, connect.NewRequest(&glintv1.RunDashboardChartRequest{DashboardId: d.Id, ChartId: d.Charts[0].Id})); err != nil {
		t.Errorf("running its chart: %v", err)
	}

	update := func(ctx context.Context) error {
		_, err := f.UpdateDashboard(ctx, connect.NewRequest(&glintv1.UpdateDashboardRequest{
			Id: d.Id, Version: d.Version, Input: &glintv1.DashboardInput{Name: "Mine", Charts: d.Charts},
		}))
		return err
	}
	move := func(ctx context.Context) error {
		_, err := f.MoveDashboard(ctx, connect.NewRequest(&glintv1.MoveDashboardRequest{Id: d.Id, FolderId: f.myFolder(t, ctx)}))
		return err
	}
	remove := func(ctx context.Context) error {
		_, err := f.DeleteDashboard(ctx, connect.NewRequest(&glintv1.DeleteDashboardRequest{Id: d.Id}))
		return err
	}
	for name, err := range map[string]error{"update": update(ben), "move": move(ben), "delete": remove(ben)} {
		if code(err) != connect.CodePermissionDenied {
			t.Errorf("as Viewer, %s: %v", name, err)
		}
	}
	// He can share it on as Viewer, not as Editor.
	if err := f.setGrants(ben, d.Id, &glintv1.FolderGrant{Principal: person(ben), Level: viewer}, &glintv1.FolderGrant{Principal: person(cy), Level: editor}); code(err) != connect.CodePermissionDenied {
		t.Errorf("sharing as Editor: %v", err)
	}

	// As Editor he can change it, but still not move or delete it.
	if err := f.setGrants(ada, d.Id, &glintv1.FolderGrant{Principal: person(ben), Level: editor}); err != nil {
		t.Fatal(err)
	}
	if err := update(ben); err != nil {
		t.Errorf("as Editor, update: %v", err)
	}
	for name, err := range map[string]error{"move": move(ben), "delete": remove(ben)} {
		if code(err) != connect.CodePermissionDenied {
			t.Errorf("as Editor, %s: %v", name, err)
		}
	}
	res, err := f.GetDashboardGrants(ben, connect.NewRequest(&glintv1.GetDashboardGrantsRequest{DashboardId: d.Id}))
	if err != nil || res.Msg.Sharing.CanGrant != editor {
		t.Errorf("Ben's sharing: %v, %v", res, err)
	}
	if err := remove(ada); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM dashboard_grants`).Scan(&left); err != nil || left != 0 {
		t.Errorf("%d grants left after deleting, %v", left, err)
	}
}
