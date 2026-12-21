package folders

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"unicode"
	"unicode/utf8"

	"connectrpc.com/connect"
	"github.com/google/uuid"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// Service implements FolderService.
type Service struct {
	Store *Store
}

func toProto(f Folder) *glintv1.Folder {
	return &glintv1.Folder{Id: f.ID, Name: f.Name, ParentId: f.ParentID, Private: f.OwnerID != "", MyFolder: f.MyFolder}
}

func (s *Service) ListFolders(ctx context.Context, _ *connect.Request[glintv1.ListFoldersRequest]) (*connect.Response[glintv1.ListFoldersResponse], error) {
	user := auth.CurrentUser(ctx)
	// Users get one when they sign in, but this covers any that slipped through.
	if err := s.Store.EnsureMyFolder(ctx, user.ID); err != nil {
		return nil, fail("list folders", err)
	}
	list, err := s.Store.List(ctx, user.ID)
	if err != nil {
		return nil, fail("list folders", err)
	}
	out := &glintv1.ListFoldersResponse{}
	for _, f := range list {
		out.Folders = append(out.Folders, toProto(f))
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
	f, err := s.Store.Create(ctx, auth.CurrentUser(ctx).ID, req.Msg.ParentId, name)
	if err != nil {
		return nil, fail("create folder", err)
	}
	return connect.NewResponse(&glintv1.CreateFolderResponse{Folder: toProto(f)}), nil
}

func (s *Service) RenameFolder(ctx context.Context, req *connect.Request[glintv1.RenameFolderRequest]) (*connect.Response[glintv1.RenameFolderResponse], error) {
	name, err := CleanName(req.Msg.Name)
	if err != nil {
		return nil, err
	}
	if !validID(req.Msg.Id, false) {
		return nil, fail("rename folder", ErrNotFound)
	}
	f, err := s.Store.Rename(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id, name)
	if err != nil {
		return nil, fail("rename folder", err)
	}
	return connect.NewResponse(&glintv1.RenameFolderResponse{Folder: toProto(f)}), nil
}

func (s *Service) MoveFolder(ctx context.Context, req *connect.Request[glintv1.MoveFolderRequest]) (*connect.Response[glintv1.MoveFolderResponse], error) {
	if !validID(req.Msg.Id, false) || !validID(req.Msg.ParentId, true) {
		return nil, fail("move folder", ErrNotFound)
	}
	f, err := s.Store.Move(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id, req.Msg.ParentId)
	if err != nil {
		return nil, fail("move folder", err)
	}
	return connect.NewResponse(&glintv1.MoveFolderResponse{Folder: toProto(f)}), nil
}

func (s *Service) DeleteFolder(ctx context.Context, req *connect.Request[glintv1.DeleteFolderRequest]) (*connect.Response[glintv1.DeleteFolderResponse], error) {
	if !validID(req.Msg.Id, false) {
		return nil, fail("delete folder", ErrNotFound)
	}
	if err := s.Store.Delete(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id); err != nil {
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
