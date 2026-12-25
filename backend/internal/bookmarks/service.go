package bookmarks

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"connectrpc.com/connect"
	"github.com/google/uuid"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// Service implements BookmarkService.
type Service struct {
	Store *Store
}

var kinds = map[glintv1.BookmarkKind]Kind{
	glintv1.BookmarkKind_BOOKMARK_KIND_CHART:     Chart,
	glintv1.BookmarkKind_BOOKMARK_KIND_DASHBOARD: Dashboard,
	glintv1.BookmarkKind_BOOKMARK_KIND_DOCUMENT:  Document,
	glintv1.BookmarkKind_BOOKMARK_KIND_FOLDER:    Folder,
}

func fromProto(item *glintv1.BookmarkItem) (Item, error) {
	kind, ok := kinds[item.GetKind()]
	if !ok {
		return Item{}, auth.Tell(connect.CodeInvalidArgument, "Choose a chart, a dashboard, a document, or a folder to bookmark.")
	}
	id, err := uuid.Parse(item.GetId())
	if err != nil {
		return Item{}, ErrNotFound
	}
	// The form Postgres prints, for comparing with its own.
	return Item{Kind: kind, ID: id.String()}, nil
}

func toProto(list []Bookmark) []*glintv1.Bookmark {
	out := make([]*glintv1.Bookmark, len(list))
	for i, b := range list {
		out[i] = &glintv1.Bookmark{
			Item: &glintv1.BookmarkItem{Kind: glintv1.BookmarkKind(glintv1.BookmarkKind_value["BOOKMARK_KIND_"+strings.ToUpper(string(b.Kind))]), Id: b.ID},
			Name: b.Name, ChartType: b.ChartType, FolderName: b.FolderName,
		}
	}
	return out
}

func fail(action string, err error) error {
	var already *connect.Error
	switch {
	case errors.As(err, &already):
		return already
	case errors.Is(err, ErrNotFound):
		return auth.Tell(connect.CodeNotFound, "This doesn't exist any more, or you can't see it.")
	case errors.Is(err, ErrTooMany):
		return auth.Tell(connect.CodeFailedPrecondition, fmt.Sprintf("You can have at most %d bookmarks. Remove one first.", Max))
	}
	slog.Error("bookmarks request failed", "action", action, "error", err)
	return auth.Tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}

func (s *Service) ListBookmarks(ctx context.Context, _ *connect.Request[glintv1.ListBookmarksRequest]) (*connect.Response[glintv1.ListBookmarksResponse], error) {
	list, err := s.Store.List(ctx)
	if err != nil {
		return nil, fail("list bookmarks", err)
	}
	return connect.NewResponse(&glintv1.ListBookmarksResponse{Bookmarks: toProto(list)}), nil
}

func (s *Service) AddBookmark(ctx context.Context, req *connect.Request[glintv1.AddBookmarkRequest]) (*connect.Response[glintv1.AddBookmarkResponse], error) {
	item, err := fromProto(req.Msg.Item)
	if err != nil {
		return nil, fail("add bookmark", err)
	}
	list, err := s.Store.Add(ctx, item)
	if err != nil {
		return nil, fail("add bookmark", err)
	}
	return connect.NewResponse(&glintv1.AddBookmarkResponse{Bookmarks: toProto(list)}), nil
}

func (s *Service) RemoveBookmark(ctx context.Context, req *connect.Request[glintv1.RemoveBookmarkRequest]) (*connect.Response[glintv1.RemoveBookmarkResponse], error) {
	item, err := fromProto(req.Msg.Item)
	if err != nil {
		return nil, fail("remove bookmark", err)
	}
	list, err := s.Store.Remove(ctx, item)
	if err != nil {
		return nil, fail("remove bookmark", err)
	}
	return connect.NewResponse(&glintv1.RemoveBookmarkResponse{Bookmarks: toProto(list)}), nil
}

func (s *Service) ReorderBookmarks(ctx context.Context, req *connect.Request[glintv1.ReorderBookmarksRequest]) (*connect.Response[glintv1.ReorderBookmarksResponse], error) {
	items := make([]Item, 0, len(req.Msg.Items))
	for _, i := range req.Msg.Items {
		item, err := fromProto(i)
		if err != nil {
			return nil, fail("reorder bookmarks", err)
		}
		items = append(items, item)
	}
	list, err := s.Store.Reorder(ctx, items)
	if err != nil {
		return nil, fail("reorder bookmarks", err)
	}
	return connect.NewResponse(&glintv1.ReorderBookmarksResponse{Bookmarks: toProto(list)}), nil
}
