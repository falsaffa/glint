package contexts_test

import (
	"context"
	"fmt"
	"slices"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

const (
	inferred  = glintv1.ContextStatus_CONTEXT_STATUS_INFERRED
	confirmed = glintv1.ContextStatus_CONTEXT_STATUS_CONFIRMED
	approved  = glintv1.ContextStatus_CONTEXT_STATUS_APPROVED
)

func (f *fixture) save(ctx context.Context, req *glintv1.SaveContextRequest) (*glintv1.ContextEntry, error) {
	res, err := f.SaveContext(ctx, connect.NewRequest(req))
	if err != nil {
		return nil, err
	}
	return res.Msg.Entry, nil
}

func (f *fixture) mustSave(ctx context.Context, in *glintv1.ContextInput) *glintv1.ContextEntry {
	f.t.Helper()
	e, err := f.save(ctx, &glintv1.SaveContextRequest{Input: in, Confirmed: true})
	if err != nil {
		f.t.Fatal(err)
	}
	return e
}

func (f *fixture) forget(ctx context.Context, id string) error {
	_, err := f.ForgetContext(ctx, connect.NewRequest(&glintv1.ForgetContextRequest{Id: id}))
	return err
}

// overview is what an app gets before it queries anything.
func (f *fixture) overview(ctx context.Context) (definitions, preferences []string) {
	f.t.Helper()
	got, err := f.Overview(ctx)
	if err != nil {
		f.t.Fatal(err)
	}
	for _, d := range got.Definitions {
		definitions = append(definitions, d.Name)
	}
	for _, p := range got.Preferences {
		preferences = append(preferences, p.Name+": "+p.Meaning)
	}
	return definitions, preferences
}

func TestAnAppRemembers(t *testing.T) {
	f := newFixture(t)
	app := auth.WithApp(f.ben, "Claude")
	churn := word("Churn")
	saved, err := f.save(app, &glintv1.SaveContextRequest{Input: churn})
	if err != nil || saved.Status != inferred || saved.Owner != "Ben" || !saved.Mine || saved.Version != 1 {
		t.Fatalf("got %v, %v", saved, err)
	}
	// Another conversation finds it, and other people's don't.
	if names, notDefined := f.find(auth.WithApp(f.ben, "ChatGPT"), "", "churn"); !slices.Equal(names, []string{"Churn"}) || notDefined {
		t.Errorf("got %v, %v", names, notDefined)
	}
	if names, notDefined := f.find(auth.WithApp(f.vera, "Claude"), "", "churn"); len(names) > 0 || !notDefined {
		t.Errorf("Vera gets %v", names)
	}
	if got, _ := f.overview(app); !slices.Equal(got, []string{"Churn"}) {
		t.Errorf("got %v", got)
	}

	// Confirming it isn't a new version.
	saved, err = f.save(app, &glintv1.SaveContextRequest{Id: saved.Id, Version: 1, Input: churn, Confirmed: true})
	if err != nil || saved.Status != confirmed || saved.Version != 1 {
		t.Errorf("got %v, %v", saved, err)
	}
	// Then an app doesn't change it by itself, and a stale one doesn't either.
	changed := proto.Clone(churn).(*glintv1.ContextInput)
	changed.Meaning = "A customer who left for 30 days."
	_, err = f.save(app, &glintv1.SaveContextRequest{Id: saved.Id, Version: 1, Input: changed})
	wantCode(t, err, connect.CodeFailedPrecondition, "ask them")
	_, err = f.save(app, &glintv1.SaveContextRequest{Id: saved.Id, Version: 7, Input: changed, Confirmed: true})
	wantCode(t, err, connect.CodeAborted, "version 1")
	saved, err = f.save(app, &glintv1.SaveContextRequest{Id: saved.Id, Version: 1, Input: changed, Confirmed: true, Reason: "Ben said so"})
	if err != nil || saved.Version != 2 {
		t.Fatalf("got %v, %v", saved, err)
	}
	versions, err := f.ListContextVersions(f.ben, connect.NewRequest(&glintv1.ListContextVersionsRequest{Id: saved.Id}))
	if err != nil || len(versions.Msg.Versions) != 2 || versions.Msg.Versions[0].App != "Claude" || versions.Msg.Versions[0].Reason != "Ben said so" {
		t.Errorf("got %v, %v", versions, err)
	}

	// Saving the same word twice says which entry to change.
	_, err = f.save(app, &glintv1.SaveContextRequest{Input: word("churn")})
	wantCode(t, err, connect.CodeAlreadyExists, saved.Id)
	if err := f.forget(app, saved.Id); err != nil {
		t.Fatal(err)
	}
	if names, _ := f.find(app, "", "churn"); len(names) > 0 {
		t.Errorf("it's still there: %v", names)
	}
}

func TestOnlyItsOwnerChangesAnOwnEntry(t *testing.T) {
	f := newFixture(t)
	mine := f.mustSave(f.ben, word("Churn"))
	organizations := f.mustCreate(word("Region"))

	// Admins can open it on the website, and nobody else can.
	if e := f.get(f.ada, mine.Id); e.Owner != "Ben" || e.Mine {
		t.Errorf("got %v", e)
	}
	for name, ctx := range map[string]context.Context{"Vera": f.vera, "Ada's app": auth.WithApp(f.ada, "Claude")} {
		if res, err := f.GetContext(ctx, connect.NewRequest(&glintv1.GetContextRequest{Ids: []string{mine.Id}})); err != nil || len(res.Msg.Entries) > 0 {
			t.Errorf("%s gets %v, %v", name, res, err)
		}
		_, err := f.ListContextVersions(ctx, connect.NewRequest(&glintv1.ListContextVersionsRequest{Id: mine.Id}))
		wantCode(t, err, connect.CodeNotFound, "")
		if names, _ := f.find(ctx, "", "churn"); len(names) > 0 {
			t.Errorf("%s finds %v", name, names)
		}
		wantCode(t, f.forget(ctx, mine.Id), connect.CodeNotFound, "")
	}
	// What an admin finds is used in their answers, so it never has other people's.
	if names, _ := f.find(f.ada, "", "churn"); len(names) > 0 {
		t.Errorf("Ada finds %v", names)
	}

	_, err := f.save(f.ada, &glintv1.SaveContextRequest{Id: mine.Id, Version: 1, Input: word("Churn")})
	wantCode(t, err, connect.CodePermissionDenied, "only they")
	wantCode(t, f.forget(f.ada, mine.Id), connect.CodePermissionDenied, "only they")
	_, err = f.update(mine, 1, func(in *glintv1.ContextInput) { in.Meaning = "Else" })
	wantCode(t, err, connect.CodePermissionDenied, "only they")
	_, err = f.DeleteContext(f.ada, connect.NewRequest(&glintv1.DeleteContextRequest{Id: mine.Id}))
	wantCode(t, err, connect.CodePermissionDenied, "only they")
	// And nobody saves the organization's as their own, admins included.
	for _, ctx := range []context.Context{f.ada, f.ben, auth.WithApp(f.ada, "Claude")} {
		_, err = f.save(ctx, &glintv1.SaveContextRequest{Id: organizations.Id, Version: 1, Input: word("Region"), Confirmed: true})
		wantCode(t, err, connect.CodePermissionDenied, "organization's")
		wantCode(t, f.forget(ctx, organizations.Id), connect.CodePermissionDenied, "organization's")
	}

	list := func(ctx context.Context, everyones bool) ([]string, error) {
		res, err := f.ListContext(ctx, connect.NewRequest(&glintv1.ListContextRequest{Everyones: everyones}))
		if err != nil {
			return nil, err
		}
		var out []string
		for _, e := range res.Msg.Entries {
			out = append(out, e.Name+" "+e.Owner)
		}
		return out, nil
	}
	for _, tt := range []struct {
		ctx       context.Context
		everyones bool
		want      []string
	}{
		{f.ben, false, []string{"Churn Ben", "Region "}},
		{f.vera, false, []string{"Region "}},
		{f.ada, false, []string{"Region "}},
		{f.ada, true, []string{"Churn Ben", "Region "}},
		{auth.WithApp(f.ada, "Claude"), true, []string{"Region "}},
	} {
		if got, err := list(tt.ctx, tt.everyones); err != nil || !slices.Equal(got, tt.want) {
			t.Errorf("got %q, %v, want %q", got, err, tt.want)
		}
	}
	_, err = list(f.ben, true)
	wantCode(t, err, connect.CodePermissionDenied, "")
}

func TestTheOrganizationsDefinitionWins(t *testing.T) {
	f := newFixture(t)
	app := auth.WithApp(f.ben, "Claude")
	// Ben's own come first, and then the organization defines one of them.
	mine := f.mustSave(f.ben, &glintv1.ContextInput{
		Type: segment, Name: "Client", Meaning: "Any company.", Everywhere: true,
		Segments: []*glintv1.ContextSegment{{ConnectionId: f.production, Table: "companies", Condition: "status <> 'canceled'"}},
	})
	run := func() []string {
		res, err := f.ForSQL(app, f.production, "SELECT count(*) FROM companies")
		if err != nil {
			t.Fatal(err)
		}
		return describe(res)
	}
	if got := run(); !slices.Equal(got, []string{"Client, not found"}) {
		t.Errorf("got %q", got)
	}
	customer := f.mustCreate(f.customer())
	if got := run(); !slices.Equal(got, []string{"Customer, not found"}) {
		t.Errorf("got %q", got)
	}
	if e := f.get(app, mine.Id); e.OverruledBy != customer.Id {
		t.Errorf("got %v", e)
	}
	// Only where the organization's applies.
	if names, _ := f.find(app, f.production, "client"); !slices.Equal(names, []string{"Customer"}) {
		t.Errorf("got %v", names)
	}
	if names, _ := f.find(f.ben, f.warehouse, "client"); !slices.Equal(names, []string{"Client"}) {
		t.Errorf("got %v", names)
	}
	// His can still be changed, but not take another of the organization's names.
	in := proto.Clone(mine.Entry).(*glintv1.ContextInput)
	in.Meaning = "Any company that hasn't left."
	mine, err := f.save(f.ben, &glintv1.SaveContextRequest{Id: mine.Id, Version: 1, Input: in})
	if err != nil {
		t.Fatal(err)
	}
	in.OtherNames = []string{"customer"}
	_, err = f.save(f.ben, &glintv1.SaveContextRequest{Id: mine.Id, Version: 2, Input: in})
	wantCode(t, err, connect.CodeAlreadyExists, "suggest a change")
	_, err = f.save(app, &glintv1.SaveContextRequest{Input: word("customer")})
	wantCode(t, err, connect.CodeAlreadyExists, customer.Id)
	// Vera can have a word that Ben has.
	f.mustSave(f.vera, word("Churn"))
	f.mustSave(f.ben, word("Churn"))
}

func TestAPersonsPreferenceWins(t *testing.T) {
	f := newFixture(t)
	like := func(name, meaning string, where ...string) *glintv1.ContextInput {
		return &glintv1.ContextInput{Type: preference, Name: name, Meaning: meaning, Everywhere: len(where) == 0, ConnectionIds: where}
	}
	f.mustCreate(like("Charts", "Bars."))
	f.mustCreate(like("Currency", "In USD."))
	f.mustSave(f.ben, like("charts", "Lines."))
	f.mustSave(f.ben, like("Currency", "In KWD.", f.production))
	if _, got := f.overview(f.ben); !slices.Equal(got, []string{"charts: Lines.", "Currency: In KWD.", "Currency: In USD."}) {
		t.Errorf("got %q", got)
	}
	if _, got := f.overview(f.vera); !slices.Equal(got, []string{"Charts: Bars.", "Currency: In USD."}) {
		t.Errorf("got %q", got)
	}
	// An app changes the one they have, rather than adding another.
	_, err := f.save(auth.WithApp(f.ben, "Claude"), &glintv1.SaveContextRequest{Input: like("Charts", "Pies."), Confirmed: true})
	wantCode(t, err, connect.CodeAlreadyExists, "Change that one")
}

func TestSharingAnOwnEntry(t *testing.T) {
	f := newFixture(t)
	app := auth.WithApp(f.ben, "Claude")
	guess, err := f.save(app, &glintv1.SaveContextRequest{Input: word("Churn")})
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.suggest(app, &glintv1.SuggestContextRequest{Input: guess.Entry, FromId: guess.Id})
	wantCode(t, err, connect.CodeFailedPrecondition, "Confirm it")
	if _, err := f.save(f.ben, &glintv1.SaveContextRequest{Id: guess.Id, Version: 1, Input: guess.Entry}); err != nil {
		t.Fatal(err)
	}
	_, err = f.suggest(f.vera, &glintv1.SuggestContextRequest{Input: guess.Entry, FromId: guess.Id})
	wantCode(t, err, connect.CodeNotFound, "")
	_, err = f.suggest(f.ben, &glintv1.SuggestContextRequest{Input: guess.Entry, Id: guess.Id, Version: 1})
	wantCode(t, err, connect.CodeInvalidArgument, "from_id")
	id := f.mustSuggest(app, &glintv1.SuggestContextRequest{Input: guess.Entry, FromId: guess.Id})
	// It stays his until it's approved.
	if e := f.get(f.ben, guess.Id); e.Status != confirmed {
		t.Errorf("got %v", e)
	}
	entry, err := f.approve(id, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if e := f.get(f.ben, entry); e.Status != approved || e.Owner != "" || e.Mine {
		t.Errorf("got %v", e)
	}
	wantCode(t, f.forget(f.ben, guess.Id), connect.CodeNotFound, "")
	if got := f.told(f.ben); got != "Ada added Churn, which you suggested: It's the organization's now, so your own was archived." {
		t.Errorf("got %q", got)
	}

	// An admin can add one directly.
	mine := f.mustSave(f.vera, word("Lead"))
	res, err := f.CreateContext(f.ada, connect.NewRequest(&glintv1.CreateContextRequest{Input: mine.Entry, FromId: mine.Id}))
	if err != nil || res.Msg.Entry.Status != approved {
		t.Fatalf("got %v, %v", res, err)
	}
	if got := f.told(f.vera); got != "Ada added your Lead for everyone: It's the organization's now, so your own was archived." {
		t.Errorf("got %q", got)
	}
	_, err = f.CreateContext(f.ada, connect.NewRequest(&glintv1.CreateContextRequest{Input: word("Other"), FromId: mine.Id}))
	wantCode(t, err, connect.CodeNotFound, "")
}

func TestOwnEntriesHaveALimit(t *testing.T) {
	f := newFixture(t)
	if _, err := f.pool.Exec(t.Context(), `
		INSERT INTO context_entries (type, name, meaning, everywhere, owner_id, status)
		SELECT 'note', 'Note ' || n, 'Some', true, $1, 'confirmed' FROM generate_series(1, 200) n`, auth.CurrentUser(f.ben).ID); err != nil {
		t.Fatal(err)
	}
	_, err := f.save(f.ben, &glintv1.SaveContextRequest{Input: word("Churn")})
	wantCode(t, err, connect.CodeFailedPrecondition, fmt.Sprint(200))
	f.mustSave(f.vera, word("Churn"))
	f.mustCreate(word("Region"))
}
