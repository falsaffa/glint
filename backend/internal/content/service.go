// Package content is Settings › Content: how admins reach every folder,
// including ones no one has access to and every user's My Folder. It reads
// folders and what's in them, and changes only grants, so an admin can give
// themselves access and then work in Browse like anyone else.
package content

import (
	"context"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/folders"
)

// Service implements ContentService. Every method is for admins only.
type Service struct {
	Folders *folders.Store
	Charts  *charts.Store
}

func (s *Service) ListContentFolders(ctx context.Context, _ *connect.Request[glintv1.ListContentFoldersRequest]) (*connect.Response[glintv1.ListContentFoldersResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	list, err := s.Folders.ListAll(ctx)
	if err != nil {
		return nil, folders.Fail("list all folders", err)
	}
	out := &glintv1.ListContentFoldersResponse{}
	for _, f := range list {
		c := &glintv1.ContentFolder{
			Id: f.ID, Name: f.Name, ParentId: f.ParentID, MyFolder: f.MyFolder,
			Access: f.Level.ToProto(), GrantCount: int32(f.Grants),
		}
		if f.OwnerID != "" {
			c.OwnerName = f.OwnerName
		}
		out.Folders = append(out.Folders, c)
	}
	return connect.NewResponse(out), nil
}

func (s *Service) ListContentItems(ctx context.Context, req *connect.Request[glintv1.ListContentItemsRequest]) (*connect.Response[glintv1.ListContentItemsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if !folders.ValidID(req.Msg.FolderId) {
		return nil, folders.Fail("list content", folders.ErrNotFound)
	}
	list, dashboards, err := s.Charts.ListAsAdmin(ctx, req.Msg.FolderId)
	if err != nil {
		return nil, folders.Fail("list content", err)
	}
	out := &glintv1.ListContentItemsResponse{}
	for _, c := range list {
		out.Charts = append(out.Charts, &glintv1.ChartSummary{
			Id: c.ID, FolderId: c.FolderID, Name: c.Name, Description: c.Description, Type: c.Type,
			UpdatedBy: c.UpdatedBy, UpdatedAt: timestamppb.New(c.UpdatedAt),
		})
	}
	for _, d := range dashboards {
		out.Dashboards = append(out.Dashboards, &glintv1.DashboardSummary{
			Id: d.ID, FolderId: d.FolderID, Name: d.Name, Description: d.Description, ChartCount: d.ChartCount, TextCount: d.TextCount,
			UpdatedBy: d.UpdatedBy, UpdatedAt: timestamppb.New(d.UpdatedAt),
		})
	}
	return connect.NewResponse(out), nil
}

func (s *Service) GetContentGrants(ctx context.Context, req *connect.Request[glintv1.GetContentGrantsRequest]) (*connect.Response[glintv1.GetContentGrantsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if !folders.ValidID(req.Msg.FolderId) {
		return nil, folders.Fail("get grants", folders.ErrNotFound)
	}
	g, err := s.Folders.GrantsAsAdmin(ctx, req.Msg.FolderId)
	if err != nil {
		return nil, folders.Fail("get grants", err)
	}
	out := &glintv1.GetContentGrantsResponse{MyFolder: g.MyFolder}
	out.Grants, out.Inherited, out.Owner = folders.GrantsToProto(g)
	return connect.NewResponse(out), nil
}

func (s *Service) SetContentGrants(ctx context.Context, req *connect.Request[glintv1.SetContentGrantsRequest]) (*connect.Response[glintv1.SetContentGrantsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if !folders.ValidID(req.Msg.FolderId) {
		return nil, folders.Fail("set grants", folders.ErrNotFound)
	}
	list, err := folders.GrantsFromProto(req.Msg.Grants)
	if err != nil {
		return nil, err
	}
	if err := s.Folders.SetGrantsAsAdmin(ctx, req.Msg.FolderId, list); err != nil {
		return nil, folders.Fail("set grants", err)
	}
	return connect.NewResponse(&glintv1.SetContentGrantsResponse{}), nil
}
