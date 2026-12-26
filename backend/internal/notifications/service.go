package notifications

import (
	"context"
	"errors"
	"log/slog"
	"strconv"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/notify"
)

// Service implements NotificationService.
type Service struct {
	Store *Store
}

var kinds = map[notify.Kind]glintv1.NotificationTargetKind{
	notify.User:       glintv1.NotificationTargetKind_NOTIFICATION_TARGET_KIND_USER,
	notify.Group:      glintv1.NotificationTargetKind_NOTIFICATION_TARGET_KIND_GROUP,
	notify.Chart:      glintv1.NotificationTargetKind_NOTIFICATION_TARGET_KIND_CHART,
	notify.Dashboard:  glintv1.NotificationTargetKind_NOTIFICATION_TARGET_KIND_DASHBOARD,
	notify.Folder:     glintv1.NotificationTargetKind_NOTIFICATION_TARGET_KIND_FOLDER,
	notify.Context:    glintv1.NotificationTargetKind_NOTIFICATION_TARGET_KIND_CONTEXT,
	notify.Suggestion: glintv1.NotificationTargetKind_NOTIFICATION_TARGET_KIND_SUGGESTION,
	notify.AuditLog:   glintv1.NotificationTargetKind_NOTIFICATION_TARGET_KIND_AUDIT_LOG,
	notify.Email:      glintv1.NotificationTargetKind_NOTIFICATION_TARGET_KIND_EMAIL,
}

// maxIDs is far more than anyone can see at once.
const maxIDs = 500

func fail(action string, err error) error {
	if errors.Is(err, context.Canceled) {
		return auth.Tell(connect.CodeCanceled, "Cancelled.")
	}
	slog.Error("notifications request failed", "action", action, "error", err)
	return auth.Tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}

func parseID(value string) (int64, error) {
	id, err := strconv.ParseInt(value, 10, 64)
	if err != nil || id <= 0 {
		return 0, auth.Tell(connect.CodeInvalidArgument, "That isn't a notification's ID.")
	}
	return id, nil
}

func (s *Service) ListNotifications(ctx context.Context, req *connect.Request[glintv1.ListNotificationsRequest]) (*connect.Response[glintv1.ListNotificationsResponse], error) {
	var before int64
	if req.Msg.GetBefore() != "" {
		var err error
		if before, err = parseID(req.Msg.GetBefore()); err != nil {
			return nil, err
		}
	}
	list, more, err := s.Store.List(ctx, before)
	if err != nil {
		return nil, fail("list notifications", err)
	}
	unread, err := s.Store.Unread(ctx)
	if err != nil {
		return nil, fail("count notifications", err)
	}
	res := &glintv1.ListNotificationsResponse{More: more, Unread: uint32(unread)}
	for _, n := range list {
		res.Notifications = append(res.Notifications, &glintv1.Notification{
			Id: strconv.FormatInt(n.ID, 10), Title: n.Title, Detail: n.Detail,
			Target:    &glintv1.NotificationTarget{Kind: kinds[n.Target.Kind], Id: n.Target.ID},
			CreatedAt: timestamppb.New(n.CreatedAt), Read: n.Read,
		})
	}
	return connect.NewResponse(res), nil
}

func (s *Service) CountUnreadNotifications(ctx context.Context, _ *connect.Request[glintv1.CountUnreadNotificationsRequest]) (*connect.Response[glintv1.CountUnreadNotificationsResponse], error) {
	unread, err := s.Store.Unread(ctx)
	if err != nil {
		return nil, fail("count notifications", err)
	}
	return connect.NewResponse(&glintv1.CountUnreadNotificationsResponse{Unread: uint32(unread)}), nil
}

func (s *Service) MarkNotificationsRead(ctx context.Context, req *connect.Request[glintv1.MarkNotificationsReadRequest]) (*connect.Response[glintv1.MarkNotificationsReadResponse], error) {
	if len(req.Msg.GetIds()) > maxIDs {
		return nil, auth.Tell(connect.CodeInvalidArgument, "That's too many at once. Mark all as read instead.")
	}
	ids := make([]int64, 0, len(req.Msg.GetIds()))
	for _, value := range req.Msg.GetIds() {
		id, err := parseID(value)
		if err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	if err := s.Store.MarkRead(ctx, ids); err != nil {
		return nil, fail("mark notifications as read", err)
	}
	unread, err := s.Store.Unread(ctx)
	if err != nil {
		return nil, fail("count notifications", err)
	}
	return connect.NewResponse(&glintv1.MarkNotificationsReadResponse{Unread: uint32(unread)}), nil
}

func (s *Service) MarkAllNotificationsRead(ctx context.Context, _ *connect.Request[glintv1.MarkAllNotificationsReadRequest]) (*connect.Response[glintv1.MarkAllNotificationsReadResponse], error) {
	if err := s.Store.MarkAllRead(ctx); err != nil {
		return nil, fail("mark notifications as read", err)
	}
	unread, err := s.Store.Unread(ctx)
	if err != nil {
		return nil, fail("count notifications", err)
	}
	return connect.NewResponse(&glintv1.MarkAllNotificationsReadResponse{Unread: uint32(unread)}), nil
}
