package contexts

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/documents"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/images"
	"github.com/falsaffa/glint/backend/internal/notify"
	"github.com/falsaffa/glint/backend/internal/search"
)

const (
	// maxWords is the most words one lookup takes, and maxFound the most
	// entries it returns for each.
	maxWords, maxFound = 10, 10
	// maxIDs is the most entries that GetContext opens at once.
	maxIDs = 20
	// maxNames is the most definitions that an overview names.
	maxNames = 200
)

// Service implements ContextService, MetricService, and connections.Context.
type Service struct {
	Store       *Store
	Connections *connections.Service
	// Charts, Dashboards, and Documents open what someone attaches a copy of.
	Charts     ChartGetter
	Dashboards DashboardGetter
	Documents  DocumentGetter
	// Images are the pictures in documents.
	Images *images.Images
	// BaseURL is Glint's address, for links to its pages.
	BaseURL *url.URL
}

var _ connections.Context = (*Service)(nil)

// viewer is what the user may see. Everyone sees the words, and where they
// apply. SQL and tables are for whoever can query the connection.
type viewer struct {
	userID string
	all    bool
	ids    map[string]bool
	// names are every connection's.
	names map[string]string
}

func (s *Service) viewer(ctx context.Context) (viewer, error) {
	ids, all, err := s.Connections.Store.Queryable(ctx)
	if err != nil {
		return viewer{}, err
	}
	names, err := s.Store.ConnectionNames(ctx)
	return viewer{userID: auth.CurrentUser(ctx).ID, all: all, ids: ids, names: names}, err
}

// reader is the user, who gets the organization's entries and their own. Admins
// can also open everyone else's on the website. An AI app never gets those,
// so nothing that isn't approved changes someone else's answers.
func reader(ctx context.Context) Reader {
	user := auth.CurrentUser(ctx)
	return Reader{UserID: user.ID, Everyones: user.Role == auth.RoleAdmin && !auth.FromApp(ctx)}
}

// own is the user, who gets the organization's entries and their own.
func own(ctx context.Context) Reader { return Reader{UserID: auth.CurrentUser(ctx).ID} }

func (v viewer) canQuery(connectionID string) bool { return v.all || v.ids[connectionID] }

// content writes what an entry says, and whether something was left out.
func (v viewer) content(c Content) (out *glintv1.ContextInput, hidden bool) {
	out = &glintv1.ContextInput{
		Type: typeToProto(c.Type), Name: c.Name, OtherNames: c.OtherNames, Meaning: c.Meaning,
		Everywhere: c.Everywhere, ConnectionIds: c.Connections,
	}
	for _, seg := range c.Segments {
		if !v.canQuery(seg.ConnectionID) {
			hidden = true
			continue
		}
		out.Segments = append(out.Segments, &glintv1.ContextSegment{ConnectionId: seg.ConnectionID, Table: seg.String(), Condition: seg.Condition})
	}
	for _, chart := range c.Charts {
		if !v.canQuery(chart.ConnectionID) {
			hidden = true
			continue
		}
		out.Charts = append(out.Charts, &glintv1.ContextChart{
			ConnectionId: chart.ConnectionID, Query: chart.SQL, Config: chart.Config, AddsUp: chart.AddsUp,
			Filters: charts.FiltersToProto(chart.Filters),
		})
	}
	if c.Type == Note {
		for _, t := range c.Tables {
			if !v.canQuery(t.ConnectionID) {
				hidden = true
				continue
			}
			out.Tables = append(out.Tables, &glintv1.ContextTable{ConnectionId: t.ConnectionID, Table: t.String()})
		}
	}
	for _, a := range c.Attachments {
		out.Attachments = append(out.Attachments, v.attachment(a))
	}
	return out, hidden
}

var statuses = map[Status]glintv1.ContextStatus{
	Inferred: glintv1.ContextStatus_CONTEXT_STATUS_INFERRED, Confirmed: glintv1.ContextStatus_CONTEXT_STATUS_CONFIRMED,
	Approved: glintv1.ContextStatus_CONTEXT_STATUS_APPROVED,
}

func timeToProto(t *time.Time) *timestamppb.Timestamp {
	if t == nil {
		return nil
	}
	return timestamppb.New(*t)
}

// overruledBy is the ID of the organization's entry that's used instead, if any.
func (e Entry) overruledBy() string {
	if len(e.overrulers) == 0 {
		return ""
	}
	return e.overrulers[0].ID
}

func (v viewer) entry(e Entry) *glintv1.ContextEntry {
	content, hidden := v.content(e.Content)
	return &glintv1.ContextEntry{
		Id: e.ID, Entry: content, NeedsAttention: v.needsAttention(e), Version: e.Version,
		UpdatedBy: e.UpdatedBy, UpdatedAt: timestamppb.New(e.UpdatedAt), MoreHidden: hidden, ChangeSuggested: e.Suggested,
		Status: statuses[e.Status], Owner: e.Owner, Mine: e.OwnerID == v.userID, OverruledBy: e.overruledBy(),
		ArchivedAt: timeToProto(e.ArchivedAt), ArchivedBy: e.ArchivedBy,
	}
}

func (v viewer) summary(e Entry) *glintv1.ContextSummary {
	out := &glintv1.ContextSummary{
		Id: e.ID, Type: typeToProto(e.Type), Name: e.Name, OtherNames: e.OtherNames, Meaning: e.Meaning,
		Everywhere: e.Everywhere, ConnectionIds: e.Connections, NeedsAttention: v.needsAttention(e),
		ChangeSuggested: e.Suggested, Status: statuses[e.Status], Owner: e.Owner, Mine: e.OwnerID == v.userID, OverruledBy: e.overruledBy(),
		ArchivedAt: timeToProto(e.ArchivedAt), ArchivedBy: e.ArchivedBy, Attachments: int32(len(e.Attachments)),
	}
	for _, seg := range e.Segments {
		if seg.ConnectionID != "" {
			out.QueryConnectionIds = append(out.QueryConnectionIds, seg.ConnectionID)
		}
	}
	for _, chart := range e.Charts {
		if chart.ConnectionID != "" {
			out.QueryConnectionIds = append(out.QueryConnectionIds, chart.ConnectionID)
		}
	}
	return out
}

// needsAttention says what's wrong with an entry.
func (v viewer) needsAttention(e Entry) []string {
	var out []string
	if !e.Everywhere && len(e.Connections) == 0 {
		out = append(out, "It applies nowhere, because its connections were deleted.")
	}
	if slices.ContainsFunc(e.Segments, func(seg Segment) bool { return seg.ConnectionID == "" }) {
		out = append(out, "A condition's connection was deleted. Choose another for it, or remove it.")
	}
	if slices.ContainsFunc(e.Charts, func(c Chart) bool { return c.ConnectionID == "" }) {
		out = append(out, "A chart's connection was deleted. Choose another for it, or remove it.")
	}
	for _, a := range e.Attachments {
		if slices.ContainsFunc(a.Connections, v.gone) {
			out = append(out, fmt.Sprintf("A database that the attached “%s” uses was deleted. Edit it to choose another, or remove it.", a.Name))
		}
	}
	for _, t := range e.Gone {
		if v.canQuery(t.ConnectionID) {
			out = append(out, fmt.Sprintf("The table %s isn't in %s any more.", t, v.names[t.ConnectionID]))
		}
	}
	return out
}

// connections names those that entries apply on or have SQL for, by name.
func (v viewer) connections(list []Entry) []*glintv1.ContextConnection {
	var out []*glintv1.ContextConnection
	seen := map[string]bool{"": true}
	add := func(id string) {
		if !seen[id] {
			seen[id] = true
			out = append(out, &glintv1.ContextConnection{Id: id, Name: v.names[id]})
		}
	}
	for _, e := range list {
		for _, id := range e.Connections {
			add(id)
		}
		for _, id := range v.summary(e).QueryConnectionIds {
			add(id)
		}
		if e.Type == Note {
			for _, t := range e.Tables {
				add(t.ConnectionID)
			}
		}
		for _, a := range e.Attachments {
			for _, id := range a.Connections {
				if !v.gone(id) {
					add(id)
				}
			}
		}
	}
	slices.SortStableFunc(out, func(a, b *glintv1.ContextConnection) int {
		return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
	})
	return out
}

func (s *Service) FindContext(ctx context.Context, req *connect.Request[glintv1.FindContextRequest]) (*connect.Response[glintv1.FindContextResponse], error) {
	const action = "find context"
	switch {
	case len(req.Msg.Words) == 0:
		return nil, invalid("Give the words to look up.")
	case len(req.Msg.Words) > maxWords:
		return nil, invalid(fmt.Sprintf("Look up at most %d words at once.", maxWords))
	}
	v, err := s.viewer(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	if id := req.Msg.ConnectionId; id != "" && v.names[id] == "" {
		return nil, fail(action, ErrNoConnection)
	}
	all, err := s.Store.List(ctx, own(ctx))
	if err != nil {
		return nil, fail(action, err)
	}
	var (
		list  []Entry
		named []search.Named
	)
	for _, e := range all {
		// Apps get every preference with the connections.
		if e.Type != Preference && (req.Msg.ConnectionId == "" || e.appliesOn(req.Msg.ConnectionId)) && !e.overruledOn(req.Msg.ConnectionId) {
			list = append(list, e)
			named = append(named, search.Named{Names: e.names(), Description: e.Meaning})
		}
	}
	res := &glintv1.FindContextResponse{}
	var (
		returned []Entry
		missing  []string
	)
	for _, word := range req.Msg.Words {
		word = strings.TrimSpace(word)
		if word == "" || utf8.RuneCountInString(word) > maxNameLength {
			return nil, invalid("Look up business words, such as “customer”, each on its own.")
		}
		out, isApproved := &glintv1.FoundContext{Word: word, NotDefined: true}, false
		for i, f := range search.Closest(word, named) {
			e := list[f.Index]
			if f.Close == search.IsName && e.Type.defines() {
				out.NotDefined = false
				isApproved = isApproved || e.OwnerID == ""
			}
			if i < maxFound {
				out.Entries = append(out.Entries, v.summary(e))
				returned = append(returned, e)
			}
		}
		if !isApproved {
			missing = append(missing, word)
		}
		res.Found = append(res.Found, out)
	}
	s.noteMissing(ctx, req.Msg.ConnectionId, missing)
	res.Connections = v.connections(returned)
	return connect.NewResponse(res), nil
}

func (s *Service) GetContext(ctx context.Context, req *connect.Request[glintv1.GetContextRequest]) (*connect.Response[glintv1.GetContextResponse], error) {
	const action = "get context"
	if len(req.Msg.Ids) > maxIDs {
		return nil, invalid(fmt.Sprintf("Open at most %d entries at once.", maxIDs))
	}
	v, err := s.viewer(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	ids := slices.DeleteFunc(slices.Clone(req.Msg.Ids), func(id string) bool { return uuid.Validate(id) != nil })
	by := reader(ctx)
	// An archived entry's page still opens. AI apps don't get one.
	by.Archived = !auth.FromApp(ctx)
	list, err := s.Store.Get(ctx, by, ids...)
	if err != nil {
		return nil, fail(action, err)
	}
	res := &glintv1.GetContextResponse{Connections: v.connections(list)}
	for _, e := range list {
		res.Entries = append(res.Entries, v.entry(e))
	}
	return connect.NewResponse(res), nil
}

func (s *Service) ListContext(ctx context.Context, req *connect.Request[glintv1.ListContextRequest]) (*connect.Response[glintv1.ListContextResponse], error) {
	const action = "list context"
	by := own(ctx)
	if req.Msg.Everyones {
		if err := auth.RequireAdmin(ctx); err != nil {
			return nil, err
		}
		by = reader(ctx)
	}
	v, err := s.viewer(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	by.Archived = true
	list, err := s.Store.List(ctx, by)
	if err != nil {
		return nil, fail(action, err)
	}
	res := &glintv1.ListContextResponse{Connections: v.connections(list)}
	var archived []Entry
	for _, e := range list {
		switch {
		case e.ArchivedAt == nil:
			res.Entries = append(res.Entries, v.summary(e))
		case e.OwnerID == "" || e.OwnerID == v.userID:
			archived = append(archived, e)
		}
	}
	slices.SortStableFunc(archived, func(a, b Entry) int { return b.ArchivedAt.Compare(*a.ArchivedAt) })
	for _, e := range archived {
		res.Archived = append(res.Archived, v.summary(e))
	}
	return connect.NewResponse(res), nil
}

func (s *Service) CreateContext(ctx context.Context, req *connect.Request[glintv1.CreateContextRequest]) (*connect.Response[glintv1.CreateContextResponse], error) {
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	const action = "create context"
	// From someone's own entry, whose SQL runs already.
	var from Entry
	if req.Msg.FromId != "" {
		var err error
		if from, err = s.get(ctx, req.Msg.FromId); err != nil {
			return nil, fail(action, err)
		}
		if from.OwnerID == "" {
			return nil, invalid("This is the organization's already.")
		}
		if err := s.Store.fill(ctx, &from); err != nil {
			return nil, fail(action, err)
		}
	}
	entry, err := s.save(ctx, req.Msg.Input, from.Content, req.Msg.Reason, func(by saving, c Content) (string, error) {
		return s.Store.Create(ctx, by, c, from.ID)
	})
	if err != nil {
		return nil, fail(action, err)
	}
	return connect.NewResponse(&glintv1.CreateContextResponse{Entry: entry}), nil
}

func (s *Service) UpdateContext(ctx context.Context, req *connect.Request[glintv1.UpdateContextRequest]) (*connect.Response[glintv1.UpdateContextResponse], error) {
	const action = "update context"
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	old, err := s.get(ctx, req.Msg.Id)
	if err != nil {
		return nil, fail(action, err)
	}
	if old.OwnerID != "" {
		return nil, errNotTheirs
	}
	// Before its SQL runs. The store checks again.
	if old.Version != req.Msg.Version {
		return nil, fail(action, ErrConflict)
	}
	if err := s.Store.fill(ctx, &old); err != nil {
		return nil, fail(action, err)
	}
	entry, err := s.save(ctx, req.Msg.Input, old.Content, req.Msg.Reason, func(by saving, c Content) (string, error) {
		return old.ID, s.Store.Update(ctx, by, old.ID, req.Msg.Version, c)
	})
	if err != nil {
		return nil, fail(action, err)
	}
	return connect.NewResponse(&glintv1.UpdateContextResponse{Entry: entry}), nil
}

// errNotTheirs is for someone's own entry, which admins can see.
var errNotTheirs = auth.Tell(connect.CodePermissionDenied, "This is someone's own entry, which only they can change.")

// SaveContext adds or changes an entry of the user's own.
func (s *Service) SaveContext(ctx context.Context, req *connect.Request[glintv1.SaveContextRequest]) (*connect.Response[glintv1.SaveContextResponse], error) {
	const action = "save context"
	user := auth.CurrentUser(ctx)
	status := Confirmed
	if auth.FromApp(ctx) && !req.Msg.Confirmed {
		status = Inferred
	}
	var old Entry
	if req.Msg.Id != "" {
		var err error
		if old, err = s.ownEntry(ctx, req.Msg.Id); err != nil {
			return nil, fail(action, err)
		}
		if old.Version != req.Msg.Version {
			return nil, errVersion(old, req.Msg.Version)
		}
		if err := s.Store.fill(ctx, &old); err != nil {
			return nil, fail(action, err)
		}
		if status == Inferred && old.Status == Confirmed {
			return nil, auth.Tell(connect.CodeFailedPrecondition, "The user confirmed this entry, so ask them before changing it. If they agree, save it as confirmed.")
		}
	}
	entry, err := s.save(ctx, req.Msg.Input, old.Content, req.Msg.Reason, func(by saving, c Content) (string, error) {
		by.owner, by.status, by.app = user.ID, status, auth.AppName(ctx)
		switch {
		case old.ID == "":
			return s.Store.Create(ctx, by, c, "")
		case !c.same(old.Content):
			return old.ID, s.Store.Update(ctx, by, old.ID, old.Version, c)
		case status == Confirmed && old.Status != Confirmed:
			return old.ID, s.Store.Confirm(ctx, user.ID, old.ID, old.Version)
		}
		return old.ID, nil
	})
	if err != nil {
		return nil, fail(action, takenFor(ctx, err))
	}
	return connect.NewResponse(&glintv1.SaveContextResponse{Entry: entry, Url: s.BaseURL.JoinPath("context", entry.Id).String()}), nil
}

// ownEntry is one that the user can change without asking an admin.
func (s *Service) ownEntry(ctx context.Context, id string) (Entry, error) {
	e, err := s.get(ctx, id)
	switch {
	case err != nil:
		return e, err
	case e.OwnerID == "":
		return e, auth.Tell(connect.CodePermissionDenied, fmt.Sprintf("“%s” is the organization's, for everyone. Suggest a change to it instead.", e.Name))
	case e.OwnerID != auth.CurrentUser(ctx).ID:
		return e, errNotTheirs
	}
	return e, nil
}

// errVersion is for a change to an entry that has changed since it was read.
func errVersion(e Entry, version int64) error {
	return auth.Tell(connect.CodeAborted, fmt.Sprintf(
		"“%s” is at version %d now, and this is about version %d. Read it again, in case it says this already.", e.Name, e.Version, version))
}

// takenFor says what to do about a name that's taken, for someone who saves
// their own entry, and for AI apps, which can open the one that has it.
func takenFor(ctx context.Context, err error) error {
	var taken *TakenError
	if !errors.As(err, &taken) {
		return err
	}
	message := fmt.Sprintf("The organization defines “%s” already, where this would apply too. If it should say something else, suggest a change to it.", taken.Name)
	if taken.Own {
		message = fmt.Sprintf("You have an entry for “%s” already, where this would apply too. Change that one instead.", taken.Name)
	}
	if auth.FromApp(ctx) {
		message += fmt.Sprintf(" Its id is %s. Open it with get_context first.", taken.ID)
	}
	return auth.Tell(connect.CodeAlreadyExists, message)
}

// save checks an entry, stores it with write, and returns it as it's saved.
func (s *Service) save(ctx context.Context, in *glintv1.ContextInput, old Content, reason string, write func(by saving, c Content) (string, error)) (*glintv1.ContextEntry, error) {
	reason, err := cleanText(reason, "reason")
	if err != nil {
		return nil, err
	}
	v, err := s.viewer(ctx)
	if err != nil {
		return nil, err
	}
	c, err := s.check(ctx, v, in, old)
	if err != nil {
		return nil, err
	}
	id, err := write(saving{userID: auth.CurrentUser(ctx).ID, actor: actor(ctx), reason: reason}, c)
	if err != nil {
		return nil, err
	}
	e, err := s.get(ctx, id)
	if err != nil {
		return nil, err
	}
	return v.entry(e), nil
}

// get is an entry in use, that the user can read.
func (s *Service) get(ctx context.Context, id string) (Entry, error) {
	return s.getAs(ctx, reader(ctx), id)
}

// getAny is an entry that the user can read, archived or not.
func (s *Service) getAny(ctx context.Context, id string) (Entry, error) {
	by := reader(ctx)
	by.Archived = true
	return s.getAs(ctx, by, id)
}

func (s *Service) getAs(ctx context.Context, by Reader, id string) (Entry, error) {
	if uuid.Validate(id) != nil {
		return Entry{}, ErrNotFound
	}
	list, err := s.Store.Get(ctx, by, id)
	if err == nil && len(list) == 0 {
		err = ErrNotFound
	}
	if err != nil {
		return Entry{}, err
	}
	return list[0], nil
}

func (s *Service) ListContextVersions(ctx context.Context, req *connect.Request[glintv1.ListContextVersionsRequest]) (*connect.Response[glintv1.ListContextVersionsResponse], error) {
	const action = "list context versions"
	if _, err := s.getAny(ctx, req.Msg.Id); err != nil {
		return nil, fail(action, err)
	}
	v, err := s.viewer(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	list, err := s.Store.Versions(ctx, req.Msg.Id)
	if err != nil {
		return nil, fail(action, err)
	}
	res := &glintv1.ListContextVersionsResponse{}
	for _, version := range list {
		content, _ := v.content(version.Content)
		res.Versions = append(res.Versions, &glintv1.ContextVersion{
			Version: version.Number, Entry: content, Reason: version.Reason,
			SavedBy: version.SavedBy, SavedAt: timestamppb.New(version.SavedAt),
			SuggestedBy: version.SuggestedBy, App: version.App, ApprovedApp: version.ApprovedApp, Event: events[version.Event],
		})
	}
	return connect.NewResponse(res), nil
}

var events = map[string]glintv1.ContextEvent{
	"archived": glintv1.ContextEvent_CONTEXT_EVENT_ARCHIVED, "restored": glintv1.ContextEvent_CONTEXT_EVENT_RESTORED,
}

func (s *Service) CountSegment(ctx context.Context, req *connect.Request[glintv1.CountSegmentRequest]) (*connect.Response[glintv1.CountSegmentResponse], error) {
	const action = "count segment"
	if err := auth.RequireQueries(ctx); err != nil {
		return nil, err
	}
	seg := req.Msg.Segment
	if uuid.Validate(seg.GetConnectionId()) != nil {
		return nil, fail(action, ErrNoConnection)
	}
	ok, err := s.Connections.Store.CanQuery(ctx, seg.ConnectionId)
	if err != nil {
		return nil, fail(action, err)
	}
	if !ok {
		s.Connections.RecordRefused(ctx, seg.ConnectionId, "SELECT count(*) FROM "+seg.Table+" WHERE "+seg.Condition)
		return nil, auth.Tell(connect.CodePermissionDenied, "You can't query this database. Ask an admin for Can query on it.")
	}
	if strings.TrimSpace(seg.Condition) == "" {
		return nil, invalid("Write the condition.")
	}
	table, err := s.findTable(ctx, seg.ConnectionId, seg.Table)
	if err != nil {
		return nil, err
	}
	matching, total, err := s.Connections.CountRows(ctx, seg.ConnectionId, table, seg.Condition)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&glintv1.CountSegmentResponse{Matching: matching, Total: total}), nil
}

// Overview is what an AI app gets before it queries anything: definitions by
// name, the notes that aren't about a table, and preferences.
func (s *Service) Overview(ctx context.Context) (*glintv1.ContextOverview, error) {
	v, err := s.viewer(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.Store.List(ctx, own(ctx))
	if err != nil {
		return nil, err
	}
	out := &glintv1.ContextOverview{}
	// Their own preferences come first, and win over the organization's.
	var theirs []Content
	for _, e := range list {
		if e.Type == Preference && e.OwnerID != "" {
			theirs = append(theirs, e.Content)
			out.Preferences = append(out.Preferences, v.summary(e))
		}
	}
	for _, e := range list {
		if !e.Everywhere && !slices.ContainsFunc(e.Connections, v.canQuery) || e.overruledOn("") {
			continue
		}
		switch {
		case e.Type == Preference:
			if e.OwnerID == "" && !slices.ContainsFunc(theirs, func(c Content) bool { return c.sharesName(e.Content) && c.covers(e.Content) }) {
				out.Preferences = append(out.Preferences, v.summary(e))
			}
		case e.Type == Note:
			if len(e.Tables) == 0 {
				out.Notes = append(out.Notes, v.summary(e))
			}
		case len(out.Definitions) == maxNames:
			out.MoreDefinitions++
		default:
			out.Definitions = append(out.Definitions, &glintv1.ContextName{
				Id: e.ID, Type: typeToProto(e.Type), Name: e.Name, OtherNames: e.OtherNames, ConnectionIds: e.Connections, Status: statuses[e.Status],
			})
		}
	}
	return out, nil
}

// ForTables is what an AI app gets with a schema: the segments and notes about
// its tables. The caller has checked that the user can query the connection.
func (s *Service) ForTables(ctx context.Context, connectionID string, tables []filters.Table) ([]*glintv1.ContextForTable, error) {
	list, err := s.Store.About(ctx, own(ctx), connectionID)
	if err != nil {
		return nil, err
	}
	return about(list, connectionID, tables, SegmentOf, Note), nil
}

// ForSQL is what comes with a query's result. The caller has checked
// that the user can query the connection.
func (s *Service) ForSQL(ctx context.Context, connectionID, sql string) ([]*glintv1.ContextForTable, error) {
	list, err := s.Store.About(ctx, own(ctx), connectionID)
	if err != nil || len(list) == 0 {
		return nil, err
	}
	reader, err := s.Connections.Reader(ctx, connectionID)
	if err != nil {
		return nil, err
	}
	reading, ok := filters.Read(reader.Dialect, sql, reader.Tables)
	if !ok {
		return nil, nil
	}
	out := about(list, connectionID, reading.Tables, SegmentOf, Metric, Note)
	for _, c := range out {
		if c.Condition == "" {
			continue
		}
		// A segment has one table on each connection.
		table, err := reader.Table(c.Tables[0])
		if err != nil {
			continue
		}
		condition, err := filters.ReadCondition(reader.Dialect, table, c.Condition, reader.Tables)
		c.ConditionNotFound = err == nil && !reading.Has(condition)
	}
	return out, nil
}

// about picks the entries about any of these tables, one type after another.
func about(list []Entry, connectionID string, tables []filters.Table, types ...Type) []*glintv1.ContextForTable {
	var out []*glintv1.ContextForTable
	for _, typ := range types {
		for _, e := range list {
			if e.Type != typ || e.overruledOn(connectionID) {
				continue
			}
			found := &glintv1.ContextForTable{Id: e.ID, Type: typeToProto(e.Type), Name: e.Name, Meaning: e.Meaning, Status: statuses[e.Status]}
			read := false
			for _, t := range e.Tables {
				if t.ConnectionID == connectionID {
					found.Tables = append(found.Tables, t.String())
					read = read || slices.Contains(tables, filters.Table{Schema: t.Schema, Name: t.Name})
				}
			}
			for _, seg := range e.Segments {
				if seg.ConnectionID == connectionID {
					found.Condition = seg.Condition
				}
			}
			if read {
				out = append(out, found)
			}
		}
	}
	return out
}

// actor is the user, as whoever is told about it reads.
func actor(ctx context.Context) notify.Actor {
	user := auth.CurrentUser(ctx)
	return notify.Actor{ID: user.ID, Name: user.Name}
}

func typeToProto(t Type) glintv1.ContextType {
	for proto, typ := range typesFromProto {
		if typ == t {
			return proto
		}
	}
	return glintv1.ContextType_CONTEXT_TYPE_UNSPECIFIED
}

// fail turns an error into one that is safe to show. Unexpected errors are
// logged and replaced.
func fail(action string, err error) error {
	var (
		already *connect.Error
		taken   *TakenError
	)
	if code, message, ok := images.Explain(err); ok {
		return auth.Tell(code, message)
	}
	switch {
	case errors.As(err, &already):
		return already
	case errors.As(err, &taken):
		if sameName(taken.Name) == sameName(taken.By) {
			return auth.Tell(connect.CodeAlreadyExists, fmt.Sprintf("“%s” is defined already, where this would apply too. Change that entry, or choose other connections.", taken.By))
		}
		return auth.Tell(connect.CodeAlreadyExists, fmt.Sprintf("“%s” is a name for “%s” already, where this would apply too. Change that entry, or choose other connections.", taken.Name, taken.By))
	case errors.Is(err, ErrNotFound):
		return auth.Tell(connect.CodeNotFound, "This entry doesn't exist any more. It may have been archived.")
	case errors.Is(err, ErrInUse):
		return auth.Tell(connect.CodeFailedPrecondition, "This entry was restored already.")
	case errors.Is(err, ErrConflict):
		return auth.Tell(connect.CodeAborted, "Someone else saved this entry since you opened it.")
	case errors.Is(err, ErrNoSuggestion):
		return auth.Tell(connect.CodeNotFound, "This suggestion doesn't exist any more. Its entry may have been deleted.")
	case errors.Is(err, ErrDecided):
		return auth.Tell(connect.CodeFailedPrecondition, "This suggestion was decided on or replaced already. Reload the page.")
	case errors.Is(err, ErrTooMany):
		return auth.Tell(connect.CodeFailedPrecondition, "You have 100 suggestions waiting, which is the most Glint keeps. Ask an admin to look at them first.")
	case errors.Is(err, ErrNoConnection), errors.Is(err, connections.ErrNotFound):
		return auth.Tell(connect.CodeFailedPrecondition, "This database connection doesn't exist any more. Choose another.")
	case errors.Is(err, documents.ErrLinkGone):
		return auth.Tell(connect.CodeFailedPrecondition, "A link card in an attached document points to something that was deleted. Remove the card, or link it to something else.")
	case errors.Is(err, documents.ErrLinkDenied):
		return auth.Tell(connect.CodePermissionDenied, "A link card in an attached document points to something you can't open, or that doesn't exist. Link only to what you can open.")
	case errors.Is(err, ErrOwnFull):
		return auth.Tell(connect.CodeFailedPrecondition, "You have 200 entries of your own, which is the most Glint keeps. Archive some that aren't needed.")
	case errors.Is(err, ErrFull):
		return auth.Tell(connect.CodeFailedPrecondition, "There are 1,000 entries, which is the most Glint keeps. Archive some that aren't needed.")
	case errors.Is(err, ErrUnstorable):
		return invalid("Remove the null characters. Glint can't store them.")
	case errors.Is(err, context.Canceled):
		return auth.Tell(connect.CodeCanceled, "Cancelled.")
	}
	slog.Error("context request failed", "action", action, "error", err)
	return auth.Tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}

func invalid(message string) error { return auth.Tell(connect.CodeInvalidArgument, message) }
