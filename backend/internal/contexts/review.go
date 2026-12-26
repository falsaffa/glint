package contexts

import (
	"cmp"
	"context"
	_ "embed"
	"errors"
	"fmt"
	"slices"
	"strings"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/filters"
)

// Guide tells an AI app how to set up context from the charts that exist.
//
//go:embed guide.md
var Guide string

var suggestionKinds = map[SuggestionKind]glintv1.SuggestionKind{
	Add: glintv1.SuggestionKind_SUGGESTION_KIND_ADD, Change: glintv1.SuggestionKind_SUGGESTION_KIND_CHANGE,
	Remove: glintv1.SuggestionKind_SUGGESTION_KIND_REMOVE,
}

var suggestionStatuses = map[string]glintv1.SuggestionStatus{
	"open": glintv1.SuggestionStatus_SUGGESTION_STATUS_OPEN, "approved": glintv1.SuggestionStatus_SUGGESTION_STATUS_APPROVED,
	"declined": glintv1.SuggestionStatus_SUGGESTION_STATUS_DECLINED, "withdrawn": glintv1.SuggestionStatus_SUGGESTION_STATUS_WITHDRAWN,
}

func (s Suggestion) toProto(userID string) *glintv1.Suggestion {
	out := &glintv1.Suggestion{
		Id: s.ID, Kind: suggestionKinds[s.Kind], Status: suggestionStatuses[s.Status], EntryId: s.EntryID,
		Type: typeToProto(s.Type), Name: s.Name, Reason: s.Reason, SuggestedBy: s.SuggestedBy, App: s.App,
		SuggestedAt: timestamppb.New(s.SuggestedAt), Mine: s.SuggesterID == userID, Answer: s.Answer, DecidedBy: s.DecidedBy, DecidedApp: s.DecidedApp,
	}
	if s.DecidedAt != nil {
		out.DecidedAt = timestamppb.New(*s.DecidedAt)
	}
	return out
}

// SuggestContext saves what someone thinks the organization's context should
// say. It's checked as if they saved it, so that what admins see works.
func (s *Service) SuggestContext(ctx context.Context, req *connect.Request[glintv1.SuggestContextRequest]) (*connect.Response[glintv1.SuggestContextResponse], error) {
	const action = "suggest context"
	in := req.Msg
	reason, err := cleanText(in.Reason, "reason")
	switch {
	case err != nil:
		return nil, err
	case reason == "":
		return nil, invalid("Say why, for the admins who decide.")
	case in.Remove && in.Id == "":
		return nil, invalid("Say which entry to remove.")
	case in.Remove && in.Input != nil:
		return nil, invalid("Either remove the entry, or say what it should be instead, not both.")
	}
	v, err := s.viewer(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	sug := Suggestion{Kind: Add, Reason: reason, App: auth.AppName(ctx)}
	var old Entry
	if in.Id != "" {
		if old, err = s.get(ctx, in.Id); err != nil {
			return nil, fail(action, err)
		}
		if old.OwnerID != "" {
			return nil, invalid("This is a person's own entry, not the organization's. To suggest it for everyone, send it as from_id, with what the organization's should say.")
		}
		if old.Version != in.Version {
			return nil, errVersion(old, in.Version)
		}
		if err := s.Store.fill(ctx, &old); err != nil {
			return nil, fail(action, err)
		}
		sug.Kind, sug.EntryID, sug.Version = Change, old.ID, old.Version
	}
	saved := old.Content
	if in.FromId != "" {
		from, err := s.ownEntry(ctx, in.FromId)
		switch {
		case err != nil:
			return nil, fail(action, err)
		case in.Remove:
			return nil, invalid("Suggesting to remove an entry takes nothing of your own.")
		case from.Status == Inferred:
			return nil, auth.Tell(connect.CodeFailedPrecondition, fmt.Sprintf("Nobody has confirmed “%s” yet. Confirm it before suggesting it for everyone.", from.Name))
		}
		sug.FromID = from.ID
		if in.Id == "" {
			if err := s.Store.fill(ctx, &from); err != nil {
				return nil, fail(action, err)
			}
			saved = from.Content
		}
	}
	name := old.Name
	if in.Remove {
		sug.Kind = Remove
	} else {
		if sug.Content, err = s.check(ctx, v, in.Input, saved); err != nil {
			return nil, fail(action, err)
		}
		if in.Id == "" {
			name = sug.Name
		} else if sug.same(old.Content) {
			return nil, invalid("This is what the entry says already.")
		}
	}
	id, replaced, err := s.Store.Suggest(ctx, actor(ctx), sug, name)
	var taken *TakenError
	if errors.As(err, &taken) && auth.FromApp(ctx) {
		return nil, auth.Tell(connect.CodeAlreadyExists, fmt.Sprintf(
			"“%s” is a name of “%s” already, where this would apply too. Open that entry with get_context, by its id %s. If it says something else, suggest a change to it instead.", taken.Name, taken.By, taken.ID))
	}
	if err != nil {
		return nil, fail(action, err)
	}
	return connect.NewResponse(&glintv1.SuggestContextResponse{
		Id: id, Url: s.suggestionURL(id), Replaced: replaced,
	}), nil
}

func (s *Service) suggestionURL(id string) string {
	return s.BaseURL.JoinPath("context", "suggestions", id).String()
}

func (s *Service) ListSuggestions(ctx context.Context, _ *connect.Request[glintv1.ListSuggestionsRequest]) (*connect.Response[glintv1.ListSuggestionsResponse], error) {
	user := auth.CurrentUser(ctx)
	var (
		list []Suggestion
		err  error
	)
	if user.Role == auth.RoleAdmin {
		list, err = s.Store.OpenSuggestions(ctx)
	} else {
		list, err = s.Store.SuggestionsBy(ctx, user.ID)
	}
	if err != nil {
		return nil, fail("list suggestions", err)
	}
	res := &glintv1.ListSuggestionsResponse{}
	for _, sug := range list {
		res.Suggestions = append(res.Suggestions, sug.toProto(user.ID))
	}
	return connect.NewResponse(res), nil
}

// suggestion is one that the user may see: any for admins, and their own for others.
func (s *Service) suggestion(ctx context.Context, id string) (Suggestion, error) {
	if uuid.Validate(id) != nil {
		return Suggestion{}, ErrNoSuggestion
	}
	sug, err := s.Store.Suggestion(ctx, id)
	if user := auth.CurrentUser(ctx); err == nil && user.Role != auth.RoleAdmin && sug.SuggesterID != user.ID {
		err = ErrNoSuggestion
	}
	return sug, err
}

func (s *Service) GetSuggestion(ctx context.Context, req *connect.Request[glintv1.GetSuggestionRequest]) (*connect.Response[glintv1.GetSuggestionResponse], error) {
	const action = "get suggestion"
	sug, err := s.suggestion(ctx, req.Msg.Id)
	if err != nil {
		return nil, fail(action, err)
	}
	v, err := s.viewer(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	res := &glintv1.GetSuggestionResponse{Suggestion: sug.toProto(auth.CurrentUser(ctx).ID), Url: s.suggestionURL(sug.ID)}
	var shown []Entry
	if sug.Kind != Remove {
		res.Input, res.MoreHidden = v.content(sug.Content)
		shown = append(shown, Entry{Content: sug.Content})
	}
	if sug.EntryID != "" {
		now, err := s.getAny(ctx, sug.EntryID)
		if err != nil {
			return nil, fail(action, err)
		}
		// AI apps don't get an entry that's archived.
		if now.ArchivedAt == nil || !auth.FromApp(ctx) {
			res.Entry = v.entry(now)
			res.ChangedSince = sug.Status == "open" && now.Version != sug.Version
			res.MoreHidden = res.MoreHidden || res.Entry.MoreHidden
			shown = append(shown, now)
		}
	}
	res.Connections = v.connections(shown)
	return connect.NewResponse(res), nil
}

// ListAffectedCharts finds the charts that have a segment's condition as it is
// now, if a suggestion would change it.
func (s *Service) ListAffectedCharts(ctx context.Context, req *connect.Request[glintv1.ListAffectedChartsRequest]) (*connect.Response[glintv1.ListAffectedChartsResponse], error) {
	const action = "list affected charts"
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	sug, err := s.suggestion(ctx, req.Msg.Id)
	if err != nil {
		return nil, fail(action, err)
	}
	res := &glintv1.ListAffectedChartsResponse{}
	if sug.Kind == Add || sug.Status != "open" {
		return connect.NewResponse(res), nil
	}
	now, err := s.get(ctx, sug.EntryID)
	if err != nil {
		return nil, fail(action, err)
	}
	for _, seg := range now.Segments {
		if seg.ConnectionID == "" {
			continue
		}
		if err := s.addAffected(ctx, seg, sug.Content, res); err != nil {
			return nil, fail(action, err)
		}
	}
	return connect.NewResponse(res), nil
}

// addAffected adds the charts that have a segment's condition, unless next has
// the same one.
func (s *Service) addAffected(ctx context.Context, seg Segment, next Content, res *glintv1.ListAffectedChartsResponse) error {
	reader, err := s.Connections.Reader(ctx, seg.ConnectionID)
	if err != nil {
		return err
	}
	table := filters.Table{Schema: seg.Schema, Name: seg.Name}
	old, err := filters.ReadCondition(reader.Dialect, table, seg.Condition, reader.Tables)
	if err != nil {
		// It can't be found in SQL if it can't be read.
		return nil
	}
	for _, n := range next.Segments {
		if n.Table == seg.Table && next.Type == SegmentOf {
			if c, err := filters.ReadCondition(reader.Dialect, table, n.Condition, reader.Tables); err == nil && old.Equal(c) {
				return nil
			}
		}
	}
	return s.Store.ChartsOn(ctx, seg.ConnectionID, func(chart using, visible bool) {
		// Reading SQL takes a moment, so only what could match is read.
		if ctx.Err() != nil || !strings.Contains(strings.ToLower(chart.SQL), strings.ToLower(seg.Name)) {
			return
		}
		if reading, ok := filters.Read(reader.Dialect, chart.SQL, reader.Tables); !ok || !reading.Has(old) {
			return
		}
		if !visible {
			res.Hidden++
			return
		}
		out := &glintv1.AffectedChart{Name: chart.Name, Dashboard: chart.Dashboard, AttachedTo: chart.Entry}
		switch chart.Kind {
		case "chart":
			out.Where = &glintv1.AffectedChart_ChartId{ChartId: chart.ID}
		case "dashboard":
			out.Where = &glintv1.AffectedChart_DashboardId{DashboardId: chart.ID}
		default:
			out.Where = &glintv1.AffectedChart_ContextId{ContextId: chart.ID}
		}
		res.Charts = append(res.Charts, out)
	})
}

func (s *Service) ApproveSuggestion(ctx context.Context, req *connect.Request[glintv1.ApproveSuggestionRequest]) (*connect.Response[glintv1.ApproveSuggestionResponse], error) {
	const action = "approve suggestion"
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	sug, err := s.suggestion(ctx, req.Msg.Id)
	if err != nil {
		return nil, fail(action, err)
	}
	content, edited := sug.Content, false
	switch {
	case sug.Status != "open":
		return nil, fail(action, forApp(ctx, ErrDecided))
	case auth.FromApp(ctx):
		if err := s.wasShown(ctx, sug, req.Msg.Shown); err != nil {
			return nil, fail(action, err)
		}
	}
	switch {
	case sug.Kind == Remove && req.Msg.Input != nil:
		return nil, invalid("This suggestion removes the entry. To change it instead, decline this and edit the entry.")
	case req.Msg.Input != nil:
		v, err := s.viewer(ctx)
		if err != nil {
			return nil, fail(action, err)
		}
		if content, err = s.check(ctx, v, req.Msg.Input, sug.Content); err != nil {
			return nil, fail(action, err)
		}
		edited = !content.same(sug.Content)
	case sug.Kind != Remove:
		for _, seg := range content.Segments {
			if seg.ConnectionID == "" {
				return nil, errDeletedSQL
			}
		}
		for _, chart := range content.Charts {
			if chart.ConnectionID == "" {
				return nil, errDeletedSQL
			}
		}
	}
	id, err := s.Store.Approve(ctx, actor(ctx), appOf(ctx), sug.ID, req.Msg.Version, content, edited)
	if err != nil {
		return nil, fail(action, forApp(ctx, err))
	}
	return connect.NewResponse(&glintv1.ApproveSuggestionResponse{EntryId: id}), nil
}

// wasShown checks that what an AI app says it showed the user is the
// suggestion. An app that asks before it runs a tool shows what it sends, so
// the user reads what they approve there too, and not only an ID.
func (s *Service) wasShown(ctx context.Context, sug Suggestion, shown *glintv1.ShownSuggestion) error {
	meaning := sug.Meaning
	if sug.Kind == Remove {
		now, err := s.get(ctx, sug.EntryID)
		if err != nil {
			return err
		}
		meaning = now.Meaning
	}
	if shown.GetKind() != suggestionKinds[sug.Kind] || !sameWords(shown.GetName(), sug.Name) || !sameWords(shown.GetMeaning(), meaning) {
		return invalid("What you sent as shown isn't this suggestion, so nothing was approved. Don't just send it again: open it with get_suggestion, show the user its kind, name, and whole meaning, and ask whether to approve it.")
	}
	return nil
}

// sameWords says whether two texts are the same, apart from spaces and lines.
func sameWords(a, b string) bool { return slices.Equal(strings.Fields(a), strings.Fields(b)) }

// appOf is what to call the AI app that made the request, or empty for the
// website.
func appOf(ctx context.Context) string {
	if !auth.FromApp(ctx) {
		return ""
	}
	return cmp.Or(auth.AppName(ctx), "an AI app")
}

// forApp says what an AI app should do about a suggestion or entry that isn't
// as it was, since it has no page to reload.
func forApp(ctx context.Context, err error) error {
	switch {
	case !auth.FromApp(ctx):
	case errors.Is(err, ErrDecided):
		return auth.Tell(connect.CodeFailedPrecondition, "This suggestion was decided on or replaced already. Open it again with get_suggestion, and tell the user what became of it.")
	case errors.Is(err, ErrConflict):
		return auth.Tell(connect.CodeAborted, "The version isn't what the entry has now, so nothing was approved. Open the suggestion again with get_suggestion, show the user what it would change, and ask them again.")
	}
	return err
}

var errDeletedSQL = auth.Tell(connect.CodeFailedPrecondition, "It has SQL for a connection that was deleted. Edit it to choose another, or to remove that.")

func (s *Service) DeclineSuggestion(ctx context.Context, req *connect.Request[glintv1.DeclineSuggestionRequest]) (*connect.Response[glintv1.DeclineSuggestionResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	reason, err := cleanText(req.Msg.Reason, "reason")
	switch {
	case err != nil:
		return nil, err
	case reason == "":
		return nil, invalid("Say why, for whoever suggested it.")
	case uuid.Validate(req.Msg.Id) != nil:
		err = ErrNoSuggestion
	default:
		err = s.decline(ctx, req.Msg, reason)
	}
	if err != nil {
		return nil, fail("decline suggestion", err)
	}
	return connect.NewResponse(&glintv1.DeclineSuggestionResponse{}), nil
}

func (s *Service) decline(ctx context.Context, req *glintv1.DeclineSuggestionRequest, reason string) error {
	if auth.FromApp(ctx) {
		sug, err := s.suggestion(ctx, req.Id)
		if err != nil {
			return err
		}
		if !sameWords(req.Name, sug.Name) {
			return invalid("This suggestion has another name, so nothing was declined. Open it with get_suggestion, and check with the user that it's the one they meant.")
		}
	}
	return forApp(ctx, s.Store.Decline(ctx, actor(ctx), appOf(ctx), req.Id, reason))
}

func (s *Service) WithdrawSuggestion(ctx context.Context, req *connect.Request[glintv1.WithdrawSuggestionRequest]) (*connect.Response[glintv1.WithdrawSuggestionResponse], error) {
	err := ErrNoSuggestion
	if uuid.Validate(req.Msg.Id) == nil {
		err = forApp(ctx, s.Store.Withdraw(ctx, auth.CurrentUser(ctx).ID, req.Msg.Id))
	}
	if err != nil {
		return nil, fail("withdraw suggestion", err)
	}
	return connect.NewResponse(&glintv1.WithdrawSuggestionResponse{}), nil
}

func (s *Service) GetContextGuide(context.Context, *connect.Request[glintv1.GetContextGuideRequest]) (*connect.Response[glintv1.GetContextGuideResponse], error) {
	return connect.NewResponse(&glintv1.GetContextGuideResponse{Guide: Guide}), nil
}
