package folders

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"strings"
	"unicode"
	"unicode/utf8"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// Service implements FolderService.
type Service struct {
	Store *Store
}

// NameFor is what a folder is called for a user. Someone else's My Folder goes
// by its owner's name.
func (f Folder) NameFor(userID string) string {
	if f.MyFolder && f.OwnerID != userID {
		return cmp.Or(f.OwnerName, "Someone") + "’s Folder"
	}
	return f.Name
}

// toProto describes a folder to the signed-in user.
func toProto(ctx context.Context, f Folder) *glintv1.Folder {
	me := auth.CurrentUser(ctx).ID
	out := &glintv1.Folder{
		Id: f.ID, Name: f.NameFor(me), ParentId: f.ParentID, Private: f.OwnerID == me,
		MyFolder: f.MyFolder && f.OwnerID == me, Access: f.Level.ToProto(),
	}
	if f.MyFolder && f.OwnerID != me {
		out.SharedMyFolder = true
	}
	return out
}

func (s *Service) ListFolders(ctx context.Context, _ *connect.Request[glintv1.ListFoldersRequest]) (*connect.Response[glintv1.ListFoldersResponse], error) {
	user := auth.CurrentUser(ctx)
	// Users get one when they sign in, but this covers any that slipped through.
	if err := s.Store.EnsureMyFolder(ctx, user.ID); err != nil {
		return nil, fail("list folders", err)
	}
	list, err := s.Store.List(ctx)
	if err != nil {
		return nil, fail("list folders", err)
	}
	top, err := s.Store.CanCreateTopLevel(ctx)
	if err != nil {
		return nil, fail("list folders", err)
	}
	out := &glintv1.ListFoldersResponse{CanCreateTopLevel: top}
	for _, f := range list {
		out.Folders = append(out.Folders, toProto(ctx, f))
	}
	return connect.NewResponse(out), nil
}

func (s *Service) CreateFolder(ctx context.Context, req *connect.Request[glintv1.CreateFolderRequest]) (*connect.Response[glintv1.CreateFolderResponse], error) {
	name, err := CleanName(req.Msg.Name)
	if err != nil {
		return nil, err
	}
	if !validID(req.Msg.ParentId, true) {
		return nil, fail("create folder", ErrNotFound)
	}
	f, err := s.Store.Create(ctx, req.Msg.ParentId, name)
	if err != nil {
		return nil, fail("create folder", err)
	}
	return connect.NewResponse(&glintv1.CreateFolderResponse{Folder: toProto(ctx, f)}), nil
}

func (s *Service) RenameFolder(ctx context.Context, req *connect.Request[glintv1.RenameFolderRequest]) (*connect.Response[glintv1.RenameFolderResponse], error) {
	name, err := CleanName(req.Msg.Name)
	if err != nil {
		return nil, err
	}
	if !validID(req.Msg.Id, false) {
		return nil, fail("rename folder", ErrNotFound)
	}
	f, err := s.Store.Rename(ctx, req.Msg.Id, name)
	if err != nil {
		return nil, fail("rename folder", err)
	}
	return connect.NewResponse(&glintv1.RenameFolderResponse{Folder: toProto(ctx, f)}), nil
}

func (s *Service) MoveFolder(ctx context.Context, req *connect.Request[glintv1.MoveFolderRequest]) (*connect.Response[glintv1.MoveFolderResponse], error) {
	if !validID(req.Msg.Id, false) || !validID(req.Msg.ParentId, true) {
		return nil, fail("move folder", ErrNotFound)
	}
	f, err := s.Store.Move(ctx, req.Msg.Id, req.Msg.ParentId)
	if err != nil {
		return nil, fail("move folder", err)
	}
	return connect.NewResponse(&glintv1.MoveFolderResponse{Folder: toProto(ctx, f)}), nil
}

func (s *Service) DeleteFolder(ctx context.Context, req *connect.Request[glintv1.DeleteFolderRequest]) (*connect.Response[glintv1.DeleteFolderResponse], error) {
	if !validID(req.Msg.Id, false) {
		return nil, fail("delete folder", ErrNotFound)
	}
	if err := s.Store.Delete(ctx, req.Msg.Id); err != nil {
		return nil, fail("delete folder", err)
	}
	return connect.NewResponse(&glintv1.DeleteFolderResponse{}), nil
}

func validID(id string, emptyAllowed bool) bool {
	return (emptyAllowed && id == "") || uuid.Validate(id) == nil
}

// MaxNameLength is the longest name a folder or chart can have.
const MaxNameLength = 100

// CleanName trims a name for a folder or chart, and checks it.
func CleanName(name string) (string, error) {
	name = strings.TrimSpace(name)
	switch {
	case name == "":
		return "", invalid("Enter a name.")
	case utf8.RuneCountInString(name) > MaxNameLength:
		return "", invalid("Use a name of at most 100 characters.")
	case strings.ContainsFunc(name, unicode.IsControl):
		return "", invalid("Use a name without line breaks or tabs.")
	}
	return name, nil
}

// fail turns an error into one that is safe to show. Unexpected errors are
// logged and replaced.
func fail(action string, err error) error {
	var already *connect.Error
	switch {
	case errors.As(err, &already):
		return already
	case errors.Is(err, ErrNotFound):
		return tell(connect.CodeNotFound, "This folder doesn't exist any more.")
	case errors.Is(err, ErrNameTaken):
		return tell(connect.CodeAlreadyExists, "There's already a folder with this name here.")
	case errors.Is(err, ErrNotEmpty):
		return tell(connect.CodeFailedPrecondition, "Only empty folders can be deleted. Move or delete what's inside first.")
	case errors.Is(err, ErrIntoItself):
		return tell(connect.CodeFailedPrecondition, "A folder can't go inside itself.")
	case errors.Is(err, ErrMyFolder):
		return tell(connect.CodeFailedPrecondition, "My Folder can't be renamed, moved, or deleted.")
	case errors.Is(err, ErrDenied):
		return tell(connect.CodePermissionDenied, "You don't have the access to do this here. Ask someone who manages the folder.")
	case errors.Is(err, ErrTopLevel):
		return tell(connect.CodePermissionDenied, "Only admins can create folders at the top level. Create it inside a folder instead.")
	case errors.Is(err, ErrBelowInherited):
		return tell(connect.CodeInvalidArgument, "A folder above already gives more access. Access can't be lowered here.")
	case errors.Is(err, ErrMyFolderAdmin):
		return tell(connect.CodeInvalidArgument, "A My Folder can be shared as Viewer or Editor. Its owner is its only Admin.")
	case errors.Is(err, access.ErrAboveOwn):
		return tell(connect.CodePermissionDenied, "You can only share up to the access you have, and only change grants at or below it.")
	case errors.Is(err, access.ErrBelowFolder):
		return tell(connect.CodeInvalidArgument, "Its folder already gives more access. Access can't be lowered here.")
	case errors.Is(err, access.ErrItemLevel):
		return invalid("Charts and dashboards can be shared as Viewer or Editor.")
	case errors.Is(err, access.ErrUnknownPrincipal):
		return tell(connect.CodeNotFound, "One of these users or groups doesn't exist any more.")
	case errors.Is(err, context.Canceled):
		return tell(connect.CodeCanceled, "Cancelled.")
	}
	slog.Error("request failed", "action", action, "error", err)
	return tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}

func tell(code connect.Code, message string) error {
	return connect.NewError(code, errors.New(message))
}

func invalid(message string) error {
	return tell(connect.CodeInvalidArgument, message)
}

// CanCreateTopLevel reports whether the signed-in user may create folders at the top level.
func (s *Store) CanCreateTopLevel(ctx context.Context) (bool, error) {
	return access.CanCreateTopLevel(ctx, s.pool, auth.CurrentUser(ctx))
}

func principalToProto(p access.Principal) *glintv1.Principal {
	out := &glintv1.Principal{Name: p.Name, Email: p.Email, Everyone: p.Everyone}
	if p.UserID != "" {
		out.Who = &glintv1.Principal_UserId{UserId: p.UserID}
		out.Role = auth.RoleToProto(p.Role)
	} else {
		out.Who = &glintv1.Principal_GroupId{GroupId: p.GroupID}
	}
	return out
}

func (s *Service) GetFolderGrants(ctx context.Context, req *connect.Request[glintv1.GetFolderGrantsRequest]) (*connect.Response[glintv1.GetFolderGrantsResponse], error) {
	if !validID(req.Msg.FolderId, false) {
		return nil, fail("get grants", ErrNotFound)
	}
	g, err := s.Store.Grants(ctx, req.Msg.FolderId)
	if err != nil {
		return nil, fail("get grants", err)
	}
	out := &glintv1.GetFolderGrantsResponse{MyFolder: g.MyFolder}
	out.Grants, out.Inherited, out.Owner = GrantsToProto(g)
	return connect.NewResponse(out), nil
}

// GrantsToProto describes a folder's grants.
func GrantsToProto(g Grants) (grants []*glintv1.FolderGrant, inherited []*glintv1.InheritedGrant, owner *glintv1.Principal) {
	for _, grant := range g.Grants {
		grants = append(grants, &glintv1.FolderGrant{Principal: principalToProto(grant.Principal), Level: grant.Level.ToProto()})
	}
	for _, grant := range g.Inherited {
		inherited = append(inherited, &glintv1.InheritedGrant{
			Principal: principalToProto(grant.Principal), Level: grant.Level.ToProto(),
			FolderId: grant.FolderID, FolderName: grant.FolderName,
		})
	}
	if g.Owner != nil {
		owner = principalToProto(*g.Owner)
	}
	return grants, inherited, owner
}

func (s *Service) SetFolderGrants(ctx context.Context, req *connect.Request[glintv1.SetFolderGrantsRequest]) (*connect.Response[glintv1.SetFolderGrantsResponse], error) {
	if !validID(req.Msg.FolderId, false) {
		return nil, fail("set grants", ErrNotFound)
	}
	list, err := GrantsFromProto(req.Msg.Grants)
	if err != nil {
		return nil, err
	}
	if err := s.Store.SetGrants(ctx, req.Msg.FolderId, list); err != nil {
		return nil, fail("set grants", err)
	}
	return connect.NewResponse(&glintv1.SetFolderGrantsResponse{}), nil
}

// GrantsFromProto checks the grants a request asks for. Its errors are ready to return.
func GrantsFromProto(in []*glintv1.FolderGrant) ([]access.Grant, error) {
	seen := map[string]bool{}
	var list []access.Grant
	for _, g := range in {
		level, ok := access.FromProto(g.GetLevel())
		if !ok {
			return nil, invalid("Choose Viewer, Editor, or Admin for each person and group.")
		}
		p := access.Principal{UserID: g.GetPrincipal().GetUserId(), GroupID: g.GetPrincipal().GetGroupId()}
		if (p.UserID == "") == (p.GroupID == "") || !validID(p.UserID+p.GroupID, false) {
			return nil, fail("set grants", access.ErrUnknownPrincipal)
		}
		if seen[p.Key()] {
			return nil, invalid("Each person and group can appear only once.")
		}
		seen[p.Key()] = true
		list = append(list, access.Grant{Principal: p, Level: level})
	}
	return list, nil
}

// ItemGrantsFromProto checks the grants a request asks for on a chart or
// dashboard. Its errors are ready to return.
func ItemGrantsFromProto(in []*glintv1.FolderGrant) ([]access.Grant, error) {
	for _, g := range in {
		if g.GetLevel() == glintv1.FolderAccess_FOLDER_ACCESS_ADMIN {
			return nil, fail("set grants", access.ErrItemLevel)
		}
	}
	return GrantsFromProto(in)
}

// SharingToProto describes who a chart or dashboard is shared with.
func SharingToProto(s access.Sharing) *glintv1.ItemSharing {
	out := &glintv1.ItemSharing{CanGrant: s.CanGrant.ToProto()}
	for _, g := range s.Grants {
		out.Grants = append(out.Grants, &glintv1.FolderGrant{Principal: principalToProto(g.Principal), Level: g.Level.ToProto()})
	}
	for _, g := range s.FromFolder {
		out.FromFolder = append(out.FromFolder, &glintv1.FolderGrant{Principal: principalToProto(g.Principal), Level: g.Level.ToProto()})
	}
	return out
}

// ValidID reports whether id could name a folder.
func ValidID(id string) bool {
	return validID(id, false)
}

// Fail turns a folder error into one that is safe to show.
func Fail(action string, err error) error {
	return fail(action, err)
}

func (s *Service) PreviewMove(ctx context.Context, req *connect.Request[glintv1.PreviewMoveRequest]) (*connect.Response[glintv1.PreviewMoveResponse], error) {
	m := req.Msg
	if !validID(m.FolderId, true) || !validID(m.FromFolderId, true) || !validID(m.ToFolderId, true) || !validID(m.ChartId, true) || !validID(m.DashboardId, true) || !validID(m.DocumentId, true) {
		return nil, fail("preview move", ErrNotFound)
	}
	what := Moving{FolderID: m.FolderId}
	switch {
	case m.ChartId != "":
		what.Kind, what.ItemID = access.Chart, m.ChartId
	case m.DashboardId != "":
		what.Kind, what.ItemID = access.Dashboard, m.DashboardId
	case m.DocumentId != "":
		what.Kind, what.ItemID = access.Document, m.DocumentId
	}
	changes, err := s.Store.PreviewMove(ctx, what, m.FromFolderId, m.ToFolderId)
	if err != nil {
		return nil, fail("preview move", err)
	}
	out := &glintv1.PreviewMoveResponse{}
	for _, c := range changes {
		out.Changes = append(out.Changes, &glintv1.AccessChange{
			Principal: principalToProto(c.Principal), Before: c.Before.ToProto(), After: c.After.ToProto(),
		})
	}
	return connect.NewResponse(out), nil
}

var sharedKinds = map[string]glintv1.SharedKind{
	"chart":     glintv1.SharedKind_SHARED_KIND_CHART,
	"dashboard": glintv1.SharedKind_SHARED_KIND_DASHBOARD,
	"document":  glintv1.SharedKind_SHARED_KIND_DOCUMENT,
	"folder":    glintv1.SharedKind_SHARED_KIND_FOLDER,
}

func (s *Service) ListShared(ctx context.Context, _ *connect.Request[glintv1.ListSharedRequest]) (*connect.Response[glintv1.ListSharedResponse], error) {
	user := auth.CurrentUser(ctx)
	list, err := s.Store.Shared(ctx)
	if err != nil {
		return nil, fail("list shared", err)
	}
	out := &glintv1.ListSharedResponse{}
	for _, item := range list {
		name := item.Name
		if item.Kind == "folder" {
			name = Folder{Name: item.Name, MyFolder: item.MyFolder, OwnerName: item.OwnerName}.NameFor(user.ID)
		}
		out.Items = append(out.Items, &glintv1.Shared{
			Kind: sharedKinds[item.Kind], Id: item.ID, Name: name, ChartType: item.ChartType,
			SharedBy: item.By, SharedAt: timestamppb.New(item.At),
		})
	}
	return connect.NewResponse(out), nil
}

func (s *Service) SearchPrincipals(ctx context.Context, req *connect.Request[glintv1.SearchPrincipalsRequest]) (*connect.Response[glintv1.SearchPrincipalsResponse], error) {
	if len(req.Msg.Query) > 200 {
		return nil, invalid("Search for a shorter name.")
	}
	found, err := s.Store.SearchPrincipals(ctx, req.Msg.Query)
	if err != nil {
		return nil, fail("search", err)
	}
	out := &glintv1.SearchPrincipalsResponse{}
	for _, p := range found {
		out.Principals = append(out.Principals, principalToProto(p))
	}
	return connect.NewResponse(out), nil
}
