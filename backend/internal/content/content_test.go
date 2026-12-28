package content_test

import (
	"context"
	"slices"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/content"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

const (
	editor = glintv1.FolderAccess_FOLDER_ACCESS_EDITOR
	admin  = glintv1.FolderAccess_FOLDER_ACCESS_ADMIN
	none   = glintv1.FolderAccess_FOLDER_ACCESS_UNSPECIFIED
)

func req[T any](m *T) *connect.Request[T] { return connect.NewRequest(m) }

func user(ctx context.Context) *glintv1.Principal {
	return &glintv1.Principal{Who: &glintv1.Principal_UserId{UserId: auth.CurrentUser(ctx).ID}}
}

// An admin reaches every folder through Content, even those no one can
// reach and others' My Folders, and can give themselves access to any.
func TestAdminsReachEverything(t *testing.T) {
	ctx := t.Context()
	pool, err := database.Open(ctx, testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(ctx, pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	users := auth.NewStore(pool)
	as := func(subject string, role auth.Role) context.Context {
		identity := auth.Identity{Issuer: "test", Subject: subject, Email: subject + "@example.com", Name: subject}
		if _, err := users.AddUser(ctx, identity, role); err != nil {
			t.Fatal(err)
		}
		token, err := users.SignIn(ctx, identity)
		if err != nil {
			t.Fatal(err)
		}
		u, err := users.UserByToken(ctx, token)
		if err != nil {
			t.Fatal(err)
		}
		return auth.WithUser(ctx, u)
	}
	ada := as("ada", auth.RoleAdmin)
	ben := as("ben", auth.RoleEditor)

	folderStore, chartStore := folders.NewStore(pool), charts.NewStore(pool, nil)
	f := &folders.Service{Store: folderStore}
	c := &charts.Service{Store: chartStore}
	s := &content.Service{Folders: folderStore, Charts: chartStore}

	// Ben keeps Plans, with a chart, in his My Folder.
	mine, err := f.ListFolders(ben, req(&glintv1.ListFoldersRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	bens := mine.Msg.Folders[0].Id
	plans, err := f.CreateFolder(ben, req(&glintv1.CreateFolderRequest{ParentId: bens, Name: "Plans"}))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.CreateChart(ben, req(&glintv1.CreateChartRequest{FolderId: plans.Msg.Folder.Id, Input: &glintv1.ChartInput{
		Name: "Ideas", Query: "SELECT 1 AS x, 2 AS y",
		Config: `{"version": 1, "type": "series", "x": {"column": "x"}, "series": [{"column": "y"}]}`,
	}})); err != nil {
		t.Fatal(err)
	}

	// Ada makes Archive and then takes everyone off it, herself included.
	made, err := f.CreateFolder(ada, req(&glintv1.CreateFolderRequest{Name: "Archive"}))
	if err != nil {
		t.Fatal(err)
	}
	archive := made.Msg.Folder.Id
	if _, err := f.SetFolderGrants(ada, req(&glintv1.SetFolderGrantsRequest{FolderId: archive})); err != nil {
		t.Fatal(err)
	}
	if _, err := f.GetFolderGrants(ada, req(&glintv1.GetFolderGrantsRequest{FolderId: archive})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("Ada still manages Archive: %v", err)
	}

	listed, err := s.ListContentFolders(ada, req(&glintv1.ListContentFoldersRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	find := func(id string) *glintv1.ContentFolder {
		i := slices.IndexFunc(listed.Msg.Folders, func(x *glintv1.ContentFolder) bool { return x.Id == id })
		if i < 0 {
			t.Fatalf("Content doesn't list %s", id)
		}
		return listed.Msg.Folders[i]
	}
	if got := find(archive); got.Access != none || got.GrantCount != 0 || got.OwnerName != "" {
		t.Errorf("Archive: %v", got)
	}
	if got := find(bens); !got.MyFolder || got.OwnerName != "ben" || got.Access != none {
		t.Errorf("Ben's My Folder: %v", got)
	}
	if got := find(plans.Msg.Folder.Id); got.MyFolder || got.OwnerName != "ben" || got.ParentId != bens || got.GrantCount != 1 {
		t.Errorf("Plans: %v", got)
	}

	items, err := s.ListContentItems(ada, req(&glintv1.ListContentItemsRequest{FolderId: plans.Msg.Folder.Id}))
	if err != nil || len(items.Msg.Charts) != 1 || items.Msg.Charts[0].Name != "Ideas" {
		t.Fatalf("Plans holds %v, %v", items, err)
	}
	if _, err := s.ListContentItems(ada, req(&glintv1.ListContentItemsRequest{FolderId: "00000000-0000-0000-0000-000000000000"})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("a folder that doesn't exist: %v", err)
	}

	grants, err := s.GetContentGrants(ada, req(&glintv1.GetContentGrantsRequest{FolderId: plans.Msg.Folder.Id}))
	if err != nil || grants.Msg.Owner.GetUserId() != auth.CurrentUser(ben).ID {
		t.Fatalf("Plans' grants: %v, %v", grants, err)
	}

	// The rules on grants still hold: a My Folder has only its owner as Admin.
	_, err = s.SetContentGrants(ada, req(&glintv1.SetContentGrantsRequest{FolderId: bens, Grants: []*glintv1.FolderGrant{{Principal: user(ada), Level: admin}}}))
	if connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("Admin on Ben's My Folder: %v", err)
	}
	if _, err := s.SetContentGrants(ada, req(&glintv1.SetContentGrantsRequest{FolderId: bens, Grants: []*glintv1.FolderGrant{{Principal: user(ada), Level: editor}}})); err != nil {
		t.Fatal(err)
	}

	// Ada gives herself Archive back, and works on it from Browse like anyone else.
	if _, err := s.SetContentGrants(ada, req(&glintv1.SetContentGrantsRequest{FolderId: archive, Grants: []*glintv1.FolderGrant{{Principal: user(ada), Level: admin}}})); err != nil {
		t.Fatal(err)
	}
	if _, err := f.RenameFolder(ada, req(&glintv1.RenameFolderRequest{Id: archive, Name: "Old"})); err != nil {
		t.Errorf("after granting herself Admin: %v", err)
	}
	browse, err := f.ListFolders(ada, req(&glintv1.ListFoldersRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(browse.Msg.Folders, func(x *glintv1.Folder) bool { return x.Id == bens && x.Access == editor }) {
		t.Errorf("Ben's My Folder isn't shared with Ada: %v", browse.Msg.Folders)
	}

	// Ben isn't an admin, so Content refuses him, though Plans is his.
	if _, err := s.ListContentItems(ben, req(&glintv1.ListContentItemsRequest{FolderId: plans.Msg.Folder.Id})); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("Ben: %v", err)
	}
}
