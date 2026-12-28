package auditlog

import (
	"context"
	"errors"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/notify"
)

// Service implements AuditService. All of it is for admins.
type Service struct {
	Store *Store
}

func fail(action string, err error) error {
	switch {
	case errors.Is(err, ErrNotFound):
		return auth.Tell(connect.CodeNotFound, "This entry isn't in the audit log any more.")
	case errors.Is(err, context.Canceled):
		return auth.Tell(connect.CodeCanceled, "Cancelled.")
	}
	slog.Error("audit log request failed", "action", action, "error", err)
	return auth.Tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}

func invalid(message string) error {
	return auth.Tell(connect.CodeInvalidArgument, message)
}

func parseID(value string) (int64, error) {
	id, err := strconv.ParseInt(value, 10, 64)
	if err != nil || id <= 0 {
		return 0, invalid("That isn't an entry's ID.")
	}
	return id, nil
}

// enum turns the database's name for one of the API's values back into it.
func enum[T ~int32](values map[string]int32, prefix, name string) T {
	return T(values[prefix+strings.ToUpper(name)])
}

func targetToProto(t audit.Target) *glintv1.AuditTarget {
	return &glintv1.AuditTarget{
		Kind: enum[glintv1.AuditTargetKind](glintv1.AuditTargetKind_value, "AUDIT_TARGET_KIND_", string(t.Kind)), Id: t.ID, Name: t.Name,
	}
}

func toProto(e Event) (*glintv1.AuditEvent, error) {
	out := &glintv1.AuditEvent{
		Id: strconv.FormatInt(e.ID, 10), At: timestamppb.New(e.At),
		Kind:   enum[glintv1.AuditKind](glintv1.AuditKind_value, "AUDIT_KIND_", e.Kind),
		Action: enum[glintv1.AuditAction](glintv1.AuditAction_value, "AUDIT_ACTION_", e.Action),
		Actor: &glintv1.AuditActor{
			Kind: enum[glintv1.AuditActorKind](glintv1.AuditActorKind_value, "AUDIT_ACTOR_KIND_", string(e.Actor.Kind)),
			Id:   e.Actor.ID, Name: e.Actor.Name, Email: e.Actor.Email,
		},
		App: e.App, Target: targetToProto(e.Target), Detail: e.Detail, Ip: e.IP, Browser: e.Browser,
	}
	for _, c := range e.Changes {
		out.Changes = append(out.Changes, &glintv1.AuditChange{What: c.What, Before: c.Before, After: c.After})
	}
	if q := e.Query; q != nil {
		out.Query = &glintv1.AuditQuery{
			Outcome:   enum[glintv1.AuditOutcome](glintv1.AuditOutcome_value, "AUDIT_OUTCOME_", q.Outcome),
			ErrorCode: q.ErrorCode, Rows: q.Rows, DurationMs: q.Duration, For: targetToProto(q.For), Query: q.SQL,
		}
		if q.KeptFrom != nil {
			out.Query.KeptFrom = timestamppb.New(*q.KeptFrom)
		}
		for _, data := range q.Filters {
			f := &glintv1.FilterValue{}
			if err := (protojson.UnmarshalOptions{DiscardUnknown: true}).Unmarshal(data, f); err != nil {
				return nil, err
			}
			out.Query.Filters = append(out.Query.Filters, f)
		}
	}
	return out, nil
}

func (s *Service) ListAuditEvents(ctx context.Context, req *connect.Request[glintv1.ListAuditEventsRequest]) (*connect.Response[glintv1.ListAuditEventsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	m := req.Msg
	f := Filter{UserID: m.UserId, About: m.IncludeAbout, Search: m.Search}
	if m.Before != "" {
		var err error
		if f.Before, err = parseID(m.Before); err != nil {
			return nil, err
		}
	}
	if m.UserId != "" && uuid.Validate(m.UserId) != nil {
		return nil, invalid("That isn't a user's ID.")
	}
	if len(m.Search) > 200 {
		return nil, invalid("Search for something shorter.")
	}
	if strings.ContainsRune(m.Search, 0) {
		return nil, invalid("Search for text.")
	}
	if m.Kind != glintv1.AuditKind_AUDIT_KIND_UNSPECIFIED {
		f.Kind = audit.KindName(m.Kind)
	}
	moment := func(t *timestamppb.Timestamp) (*time.Time, error) {
		if t == nil {
			return nil, nil
		}
		if err := t.CheckValid(); err != nil {
			return nil, invalid("Choose a date.")
		}
		at := t.AsTime()
		return &at, nil
	}
	var err error
	if f.From, err = moment(m.From); err != nil {
		return nil, err
	}
	if f.To, err = moment(m.To); err != nil {
		return nil, err
	}
	list, more, err := s.Store.List(ctx, f)
	if err != nil {
		return nil, fail("list audit events", err)
	}
	res := &glintv1.ListAuditEventsResponse{More: more}
	for _, e := range list {
		out, err := toProto(e)
		if err != nil {
			return nil, fail("list audit events", err)
		}
		res.Events = append(res.Events, out)
	}
	return connect.NewResponse(res), nil
}

func (s *Service) GetAuditEvent(ctx context.Context, req *connect.Request[glintv1.GetAuditEventRequest]) (*connect.Response[glintv1.GetAuditEventResponse], error) {
	const action = "get audit event"
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	id, err := parseID(req.Msg.Id)
	if err != nil {
		return nil, err
	}
	e, err := s.Store.Event(ctx, id)
	if err != nil {
		return nil, fail(action, err)
	}
	res := &glintv1.GetAuditEventResponse{}
	if res.Event, err = toProto(e); err != nil {
		return nil, fail(action, err)
	}
	if res.CanOpen, err = s.Store.CanOpen(ctx, e.Target); err != nil {
		return nil, fail(action, err)
	}
	if e.Query != nil {
		if res.CanOpenQueryFor, err = s.Store.CanOpen(ctx, e.Query.For); err != nil {
			return nil, fail(action, err)
		}
	}
	return connect.NewResponse(res), nil
}

func settingsToProto(s Settings) *glintv1.AuditSettings {
	return &glintv1.AuditSettings{Enabled: s.Enabled, RecordQueries: s.Queries, KeepDays: int32(s.Days)}
}

func (s *Service) GetAuditSettings(ctx context.Context, _ *connect.Request[glintv1.GetAuditSettingsRequest]) (*connect.Response[glintv1.GetAuditSettingsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	out, err := s.Store.Settings(ctx)
	if err != nil {
		return nil, fail("get audit settings", err)
	}
	return connect.NewResponse(&glintv1.GetAuditSettingsResponse{Settings: settingsToProto(out)}), nil
}

func checkDays(days int32) error {
	if days < MinDays || days > MaxDays {
		return invalid("Entries can be kept for 7 to 3,650 days.")
	}
	return nil
}

func (s *Service) UpdateAuditSettings(ctx context.Context, req *connect.Request[glintv1.UpdateAuditSettingsRequest]) (*connect.Response[glintv1.UpdateAuditSettingsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	in := req.Msg.Settings
	if in == nil {
		return nil, invalid("Choose what the audit log keeps.")
	}
	if err := checkDays(in.KeepDays); err != nil {
		return nil, err
	}
	next := Settings{Enabled: in.Enabled, Queries: in.RecordQueries, Days: int(in.KeepDays)}
	user := auth.CurrentUser(ctx)
	by := notify.Actor{ID: user.ID, Name: user.Name}
	if by.Name == "" {
		by.Name = user.Email
	}
	if err := s.Store.SetSettings(ctx, by, next); err != nil {
		return nil, fail("save audit settings", err)
	}
	slog.Info("audit log options saved", "enabled", next.Enabled, "queries", next.Queries, "days", next.Days, "by", user.ID)
	// It's saved, and entries that are too old never show, so this can also wait
	// for the next hour.
	if _, err := s.Store.Clean(ctx); err != nil {
		slog.Error("couldn't delete old audit entries", "error", err)
	}
	return connect.NewResponse(&glintv1.UpdateAuditSettingsResponse{Settings: settingsToProto(next)}), nil
}

func (s *Service) CountOldAuditEvents(ctx context.Context, req *connect.Request[glintv1.CountOldAuditEventsRequest]) (*connect.Response[glintv1.CountOldAuditEventsResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if err := checkDays(req.Msg.KeepDays); err != nil {
		return nil, err
	}
	n, err := s.Store.CountOld(ctx, int(req.Msg.KeepDays))
	if err != nil {
		return nil, fail("count old audit events", err)
	}
	return connect.NewResponse(&glintv1.CountOldAuditEventsResponse{Count: n}), nil
}
