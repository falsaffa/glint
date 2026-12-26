package contexts_test

import (
	"context"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/notifications"
)

const (
	open     = glintv1.SuggestionStatus_SUGGESTION_STATUS_OPEN
	declined = glintv1.SuggestionStatus_SUGGESTION_STATUS_DECLINED
)

func (f *fixture) suggest(ctx context.Context, req *glintv1.SuggestContextRequest) (string, error) {
	if req.Reason == "" {
		req.Reason = "Someone who canceled isn't a customer either."
	}
	res, err := f.SuggestContext(ctx, connect.NewRequest(req))
	if err != nil {
		return "", err
	}
	return res.Msg.Id, nil
}

func (f *fixture) mustSuggest(ctx context.Context, req *glintv1.SuggestContextRequest) string {
	f.t.Helper()
	id, err := f.suggest(ctx, req)
	if err != nil {
		f.t.Fatal(err)
	}
	return id
}

func (f *fixture) suggestion(ctx context.Context, id string) *glintv1.GetSuggestionResponse {
	f.t.Helper()
	res, err := f.GetSuggestion(ctx, connect.NewRequest(&glintv1.GetSuggestionRequest{Id: id}))
	if err != nil {
		f.t.Fatal(err)
	}
	return res.Msg
}

func (f *fixture) approve(id string, version int64, in *glintv1.ContextInput) (string, error) {
	res, err := f.ApproveSuggestion(f.ada, connect.NewRequest(&glintv1.ApproveSuggestionRequest{Id: id, Version: version, Input: in}))
	if err != nil {
		return "", err
	}
	return res.Msg.EntryId, nil
}

// told is what someone was last told under the bell, such as "title: detail".
func (f *fixture) told(ctx context.Context) string {
	f.t.Helper()
	list, _, err := notifications.NewStore(f.pool).List(ctx, 0)
	if err != nil {
		f.t.Fatal(err)
	}
	if len(list) == 0 {
		return ""
	}
	return strings.TrimSuffix(list[0].Title+": "+list[0].Detail, ": ")
}

func changed(e *glintv1.ContextEntry, change func(*glintv1.ContextInput)) *glintv1.SuggestContextRequest {
	in := proto.Clone(e.Entry).(*glintv1.ContextInput)
	change(in)
	return &glintv1.SuggestContextRequest{Id: e.Id, Version: e.Version, Input: in}
}

func TestAnAppCanOnlySuggest(t *testing.T) {
	f := newFixture(t)
	customer := f.mustCreate(f.customer())
	// An admin's app only suggests, too.
	app := auth.WithApp(f.ada, "Claude")
	id := f.mustSuggest(app, changed(customer, func(in *glintv1.ContextInput) {
		in.Segments[0].Condition = "status = 'active'"
	}))
	if now := f.get(f.ada, customer.Id); now.Version != 1 || !now.ChangeSuggested || !strings.Contains(now.Entry.Segments[0].Condition, "trial") {
		t.Errorf("got %v", now)
	}
	got := f.suggestion(f.ada, id)
	if s := got.Suggestion; s.App != "Claude" || s.SuggestedBy != "Ada" || !s.Mine || s.Status != open || s.Name != "Customer" || got.ChangedSince {
		t.Errorf("got %v", got)
	}
	if _, err := f.approve(id, 1, nil); err != nil {
		t.Fatal(err)
	}
	now := f.get(f.ada, customer.Id)
	if now.Version != 2 || now.ChangeSuggested || now.Entry.Segments[0].Condition != "status = 'active'" {
		t.Errorf("got %v", now)
	}
	versions, err := f.ListContextVersions(f.ada, connect.NewRequest(&glintv1.ListContextVersionsRequest{Id: customer.Id}))
	if err != nil {
		t.Fatal(err)
	}
	if v := versions.Msg.Versions[0]; v.SuggestedBy != "Ada" || v.App != "Claude" || !strings.Contains(v.Reason, "canceled") {
		t.Errorf("got %v", v)
	}
	// It can't be decided on twice.
	_, err = f.approve(id, 2, nil)
	wantCode(t, err, connect.CodeFailedPrecondition, "decided on")
}

func TestSuggestingAndDeciding(t *testing.T) {
	f := newFixture(t)
	// Anyone can suggest, Viewers too.
	id := f.mustSuggest(f.vera, &glintv1.SuggestContextRequest{Input: word("Churn"), Reason: "Nobody agrees on it."})
	if got := f.told(f.ada); got != "Vera suggested adding Churn: Nobody agrees on it." {
		t.Errorf("got %q", got)
	}
	if names, notDefined := f.find(f.ben, "", "churn"); len(names) > 0 || !notDefined {
		t.Errorf("a suggestion is used already: %v", names)
	}
	// Only admins and whoever made it see it, and only admins decide.
	_, err := f.GetSuggestion(f.ben, connect.NewRequest(&glintv1.GetSuggestionRequest{Id: id}))
	wantCode(t, err, connect.CodeNotFound, "")
	_, err = f.WithdrawSuggestion(f.ben, connect.NewRequest(&glintv1.WithdrawSuggestionRequest{Id: id}))
	wantCode(t, err, connect.CodeNotFound, "")
	_, err = f.ApproveSuggestion(f.vera, connect.NewRequest(&glintv1.ApproveSuggestionRequest{Id: id}))
	wantCode(t, err, connect.CodePermissionDenied, "")
	_, err = f.DeclineSuggestion(f.vera, connect.NewRequest(&glintv1.DeclineSuggestionRequest{Id: id, Reason: "No"}))
	wantCode(t, err, connect.CodePermissionDenied, "")
	_, err = f.ListAffectedCharts(f.vera, connect.NewRequest(&glintv1.ListAffectedChartsRequest{Id: id}))
	wantCode(t, err, connect.CodePermissionDenied, "")
	list := func(ctx context.Context) (names []string) {
		res, err := f.ListSuggestions(ctx, connect.NewRequest(&glintv1.ListSuggestionsRequest{}))
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range res.Msg.Suggestions {
			names = append(names, s.Name)
		}
		return names
	}
	if a, b, c := list(f.ada), list(f.ben), list(f.vera); !slices.Equal(a, []string{"Churn"}) || len(b) > 0 || !slices.Equal(c, []string{"Churn"}) {
		t.Errorf("got %v, %v, %v", a, b, c)
	}

	// Edit and approve.
	in := word("Churn")
	in.Meaning = "A canceled subscription."
	entryID, err := f.approve(id, 0, in)
	if err != nil {
		t.Fatal(err)
	}
	if got := f.get(f.ben, entryID); got.Entry.Meaning != "A canceled subscription." || got.UpdatedBy != "Ada" {
		t.Errorf("got %v", got)
	}
	if got := f.told(f.vera); got != "Ada added Churn, which you suggested: With some changes." {
		t.Errorf("got %q", got)
	}
	if len(list(f.ada)) > 0 || f.suggestion(f.vera, id).Suggestion.EntryId != entryID {
		t.Error("it's still waiting, or has no entry")
	}

	// Decline.
	churn := f.get(f.ben, entryID)
	id = f.mustSuggest(f.ben, changed(churn, func(in *glintv1.ContextInput) { in.OtherNames = []string{"loss"} }))
	_, err = f.DeclineSuggestion(f.ada, connect.NewRequest(&glintv1.DeclineSuggestionRequest{Id: id, Reason: " "}))
	wantCode(t, err, connect.CodeInvalidArgument, "Say why")
	if _, err = f.DeclineSuggestion(f.ada, connect.NewRequest(&glintv1.DeclineSuggestionRequest{Id: id, Reason: "Loss means money."})); err != nil {
		t.Fatal(err)
	}
	if got := f.suggestion(f.ben, id).Suggestion; got.Status != declined || got.Answer != "Loss means money." || got.DecidedBy != "Ada" {
		t.Errorf("got %v", got)
	}
	if got := f.told(f.ben); got != "Ada declined your suggestion about Churn: Loss means money." {
		t.Errorf("got %q", got)
	}

	// Remove. It's archived, someone else's suggestion is closed, and they're told.
	veras := f.mustSuggest(f.vera, changed(churn, func(in *glintv1.ContextInput) { in.Meaning = "Something else." }))
	id = f.mustSuggest(f.ben, &glintv1.SuggestContextRequest{Id: entryID, Version: 1, Remove: true})
	if got := f.suggestion(f.ada, id); got.Input != nil || got.Entry.Entry.Name != "Churn" || got.Suggestion.Name != "Churn" {
		t.Errorf("got %v", got)
	}
	if archived, err := f.approve(id, 1, nil); err != nil || archived != entryID {
		t.Fatalf("got %q, %v", archived, err)
	}
	if got := f.told(f.ben); got != "Ada archived Churn, as you suggested" {
		t.Errorf("got %q", got)
	}
	if got := f.told(f.vera); got != "Ada archived Churn: Your suggestion about it was closed." {
		t.Errorf("got %q", got)
	}
	if got := f.suggestion(f.vera, veras).Suggestion; got.Status != declined || got.Answer != "The entry was archived." {
		t.Errorf("got %v", got)
	}
	if got := f.suggestion(f.ben, id); got.Suggestion.Status != glintv1.SuggestionStatus_SUGGESTION_STATUS_APPROVED || got.Entry.ArchivedBy != "Ada" {
		t.Errorf("got %v", got)
	}
	latest := f.versions(f.ben, entryID)[0]
	if latest.Event != archived || latest.SuggestedBy != "Ben" || latest.SavedBy != "Ada" || latest.Reason != "Someone who canceled isn't a customer either." {
		t.Errorf("got %v", latest)
	}
}

func TestSuggestionsThatAreRefused(t *testing.T) {
	f := newFixture(t)
	customer := f.mustCreate(f.customer())
	for name, tt := range map[string]struct {
		as   context.Context
		req  *glintv1.SuggestContextRequest
		code connect.Code
		says string
	}{
		"without a reason":     {f.ben, &glintv1.SuggestContextRequest{Input: word("Churn"), Reason: " "}, connect.CodeInvalidArgument, "Say why"},
		"removing nothing":     {f.ben, &glintv1.SuggestContextRequest{Remove: true}, connect.CodeInvalidArgument, "which entry"},
		"both":                 {f.ben, &glintv1.SuggestContextRequest{Id: customer.Id, Version: 1, Remove: true, Input: word("Churn")}, connect.CodeInvalidArgument, "not both"},
		"an old version":       {f.ben, &glintv1.SuggestContextRequest{Id: customer.Id, Version: 7, Remove: true}, connect.CodeAborted, "Read it again"},
		"no change":            {f.ben, changed(customer, func(*glintv1.ContextInput) {}), connect.CodeInvalidArgument, "says already"},
		"a name that's taken":  {f.ben, &glintv1.SuggestContextRequest{Input: word("client")}, connect.CodeAlreadyExists, "“client” is a name for “Customer”"},
		"SQL that doesn't run": {f.ben, changed(customer, func(in *glintv1.ContextInput) { in.Segments[0].Condition = "plan = 1" }), connect.CodeInvalidArgument, "doesn't run"},
		"a Viewer's SQL": {f.vera, &glintv1.SuggestContextRequest{Input: &glintv1.ContextInput{
			Type: segment, Name: "Payer", Meaning: "Pays.", Everywhere: true, Segments: f.customer().Segments,
		}}, connect.CodePermissionDenied, "can't query"},
		"another connection's table": {f.ben, &glintv1.SuggestContextRequest{Input: &glintv1.ContextInput{
			Type: note, Name: "Cents", Meaning: "In cents.", Everywhere: true, Tables: []*glintv1.ContextTable{{ConnectionId: f.warehouse, Table: "orders"}},
		}}, connect.CodePermissionDenied, "can't query"},
	} {
		t.Run(name, func(t *testing.T) {
			if tt.req.Reason == "" {
				tt.req.Reason = "Because"
			}
			_, err := f.SuggestContext(tt.as, connect.NewRequest(tt.req))
			wantCode(t, err, tt.code, tt.says)
		})
	}
	// An app is told which entry has the name.
	_, err := f.suggest(auth.WithApp(f.ben, "Claude"), &glintv1.SuggestContextRequest{Input: word("client")})
	wantCode(t, err, connect.CodeAlreadyExists, customer.Id)
}

func TestSuggestingAgainReplacesTheFirst(t *testing.T) {
	f := newFixture(t)
	first := f.mustSuggest(f.ben, &glintv1.SuggestContextRequest{Input: word("Churn")})
	other := f.mustSuggest(f.vera, &glintv1.SuggestContextRequest{Input: word("Churn")})
	again, err := f.SuggestContext(f.ben, connect.NewRequest(&glintv1.SuggestContextRequest{Input: word("churn", f.production), Reason: "Better."}))
	if err != nil || !again.Msg.Replaced || !strings.HasSuffix(again.Msg.Url, "/context/suggestions/"+again.Msg.Id) {
		t.Fatalf("got %v, %v", again, err)
	}
	if f.suggestion(f.ben, first).Suggestion.Status == open || f.suggestion(f.vera, other).Suggestion.Status != open {
		t.Error("the wrong one was replaced")
	}
	_, err = f.approve(first, 0, nil)
	wantCode(t, err, connect.CodeFailedPrecondition, "replaced")
	if _, err := f.WithdrawSuggestion(f.vera, connect.NewRequest(&glintv1.WithdrawSuggestionRequest{Id: other})); err != nil {
		t.Fatal(err)
	}
	if _, err := f.approve(again.Msg.Id, 0, nil); err != nil {
		t.Fatal(err)
	}
}

// Someone can suggest a change to words without seeing the entry's SQL, which stays.
func TestSuggestingKeepsWhatIsHidden(t *testing.T) {
	f := newFixture(t)
	in := f.customer()
	in.ConnectionIds = append(in.ConnectionIds, f.warehouse)
	in.Segments = append(in.Segments, &glintv1.ContextSegment{ConnectionId: f.warehouse, Table: "companies", Condition: "status <> 'canceled'"})
	customer := f.mustCreate(in)
	for name, ctx := range map[string]context.Context{"Ben": f.ben, "Vera": f.vera} {
		seen := f.get(ctx, customer.Id)
		if !seen.MoreHidden {
			t.Fatalf("%s sees everything", name)
		}
		id := f.mustSuggest(ctx, changed(seen, func(in *glintv1.ContextInput) { in.Meaning = "Said by " + name }))
		got := f.suggestion(f.ada, id)
		want := proto.Clone(f.get(f.ada, customer.Id).Entry).(*glintv1.ContextInput)
		want.Meaning = "Said by " + name
		if !proto.Equal(got.Input, want) {
			t.Errorf("%s: got %v, want %v", name, got.Input, want)
		}
		if mine := f.suggestion(ctx, id); !mine.MoreHidden || len(mine.Input.Segments) == 2 {
			t.Errorf("%s sees what they can't query: %v", name, mine)
		}
	}
	// Taking away a connection takes its SQL along.
	id := f.mustSuggest(f.ben, changed(f.get(f.ben, customer.Id), func(in *glintv1.ContextInput) { in.ConnectionIds = []string{f.production} }))
	if got := f.suggestion(f.ada, id).Input; len(got.Segments) != 1 {
		t.Errorf("got %v", got)
	}
}

func TestApprovingWhatChangedSince(t *testing.T) {
	f := newFixture(t)
	customer := f.mustCreate(f.customer())
	id := f.mustSuggest(f.ben, changed(customer, func(in *glintv1.ContextInput) { in.Meaning = "New." }))
	if _, err := f.update(customer, 1, func(in *glintv1.ContextInput) { in.OtherNames = nil }); err != nil {
		t.Fatal(err)
	}
	if !f.suggestion(f.ada, id).ChangedSince {
		t.Error("the admin isn't told")
	}
	// What the admin saw is what they approve.
	_, err := f.approve(id, 1, nil)
	wantCode(t, err, connect.CodeAborted, "since you opened it")
	if _, err := f.approve(id, 2, nil); err != nil {
		t.Fatal(err)
	}

	// A deleted connection's SQL has to be changed first.
	id = f.mustSuggest(f.ben, &glintv1.SuggestContextRequest{Input: &glintv1.ContextInput{
		Type: segment, Name: "Payer", Meaning: "Pays.", Everywhere: true, Segments: f.customer().Segments,
	}})
	if err := f.Connections.Store.Delete(t.Context(), f.production); err != nil {
		t.Fatal(err)
	}
	_, err = f.approve(id, 0, nil)
	wantCode(t, err, connect.CodeFailedPrecondition, "connection doesn't exist any more")
}

func TestAffectedCharts(t *testing.T) {
	f := newFixture(t)
	customer := f.mustCreate(f.customer())
	const has, hasNot = "SELECT count(*) FROM companies AS c WHERE c.trial_ends_at < now() AND c.status='active'", "SELECT count(*) FROM companies WHERE status = 'active'"
	ctx := t.Context()
	folder := func(owner context.Context) (id string) {
		if err := f.pool.QueryRow(ctx, `SELECT id::text FROM folders WHERE my_folder AND owner_id = $1`, auth.CurrentUser(owner).ID).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	adas, bens := folder(f.ada), folder(f.ben)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := f.pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	const config = `{"version": 1, "type": "table"}`
	for _, c := range [][3]string{{"Old way", has, adas}, {"Another way", hasNot, adas}, {"Ben's", has, bens}} {
		exec(`INSERT INTO charts (name, sql, config, connection_id, folder_id) VALUES ($1, $2, $3, $4, $5)`, c[0], c[1], config, f.production, c[2])
	}
	in := f.sales(f.production)
	in.Name, in.Charts[0].Sql = "Customers over time", "SELECT date_trunc('month', trial_ends_at) AS month, count(*) AS sales FROM companies WHERE status = 'active' AND trial_ends_at < now() GROUP BY 1"
	f.mustCreate(in)

	id := f.mustSuggest(f.ben, changed(customer, func(in *glintv1.ContextInput) { in.Segments[0].Condition = "status = 'active'" }))
	affected := func(id string) (names []string, hidden int32) {
		res, err := f.ListAffectedCharts(f.ada, connect.NewRequest(&glintv1.ListAffectedChartsRequest{Id: id}))
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range res.Msg.Charts {
			names = append(names, c.Name)
		}
		return names, res.Msg.Hidden
	}
	if names, hidden := affected(id); !slices.Equal(names, []string{"Old way", "Customers over time"}) || hidden != 1 {
		t.Errorf("got %v and %d hidden", names, hidden)
	}
	// Another way to write the same condition changes nothing.
	id = f.mustSuggest(f.ben, changed(customer, func(in *glintv1.ContextInput) {
		in.Segments[0].Condition = "trial_ends_at < now() AND status = 'active'"
	}))
	if names, _ := affected(id); len(names) > 0 {
		t.Errorf("got %v", names)
	}
	id = f.mustSuggest(f.ben, &glintv1.SuggestContextRequest{Id: customer.Id, Version: 1, Remove: true})
	if names, _ := affected(id); len(names) != 2 {
		t.Errorf("got %v", names)
	}
}
