package contexts_test

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// look has someone's AI app look words up.
func (f *fixture) look(by context.Context, connectionID string, words ...string) {
	f.t.Helper()
	req := &glintv1.FindContextRequest{ConnectionId: connectionID, Words: words}
	if _, err := f.FindContext(auth.WithApp(by, "Claude"), connect.NewRequest(req)); err != nil {
		f.t.Error(err)
	}
}

// missing is what an admin sees, such as "churn, Production, 3 by 2".
func (f *fixture) missing() []string {
	f.t.Helper()
	res, err := f.ListMissingContext(f.ada, connect.NewRequest(&glintv1.ListMissingContextRequest{}))
	if err != nil {
		f.t.Fatal(err)
	}
	names := map[string]string{"": "anywhere"}
	for _, c := range res.Msg.Connections {
		names[c.Id] = c.Name
	}
	out := []string{}
	for _, w := range res.Msg.Words {
		text := fmt.Sprintf("%s, %s, %d by %d", w.Word, names[w.ConnectionId], w.Times, w.People)
		for _, own := range w.Own {
			text += ", " + own.Owner + "'s"
		}
		out = append(out, text)
	}
	return out
}

func (f *fixture) wantMissing(want ...string) {
	f.t.Helper()
	if got := f.missing(); !slices.Equal(got, want) {
		f.t.Errorf("got %q, want %q", got, want)
	}
}

func TestMissingWords(t *testing.T) {
	f := newFixture(t)
	f.wantMissing()
	// One odd lookup isn't listed. A word that's given twice is one lookup.
	f.look(f.ben, f.production, "Churn", "churn")
	f.wantMissing()
	f.look(f.ben, f.production, "churns")
	f.wantMissing("churn, Production, 2 by 1")
	// Most people first, then most lookups, and once for each connection.
	f.look(f.ada, f.warehouse, "churn")
	f.look(f.ada, f.warehouse, "churn", "MRR")
	f.look(f.ada, f.warehouse, "churn", "MRR")
	f.look(f.ada, "", "lead")
	f.look(f.vera, "", "leads")
	f.wantMissing("lead, anywhere, 2 by 2", "churn, Warehouse, 3 by 1", "churn, Production, 2 by 1", "mrr, Warehouse, 2 by 1")

	// Defining it where it applies takes it off there, by any of its names.
	churn := word("Attrition", f.production)
	churn.OtherNames = []string{"Churn"}
	f.mustCreate(churn)
	f.wantMissing("lead, anywhere, 2 by 2", "churn, Warehouse, 3 by 1", "mrr, Warehouse, 2 by 1")
	f.look(f.ben, f.production, "churn")
	f.wantMissing("lead, anywhere, 2 by 2", "churn, Warehouse, 3 by 1", "mrr, Warehouse, 2 by 1")
	// Without a connection, any definition will do.
	f.mustCreate(word("Lead", f.warehouse))
	f.wantMissing("churn, Warehouse, 3 by 1", "mrr, Warehouse, 2 by 1")

	// Not needed is for good, on every connection.
	if _, err := f.DismissMissingWord(f.ada, connect.NewRequest(&glintv1.DismissMissingWordRequest{Word: "Churns"})); err != nil {
		t.Fatal(err)
	}
	f.look(f.ada, f.warehouse, "churn")
	f.wantMissing("mrr, Warehouse, 2 by 1")

	// It's forgotten 90 days after it was last looked up.
	if _, err := f.pool.Exec(t.Context(), `UPDATE context_lookups SET last_at = now() - interval '91 days'`); err != nil {
		t.Fatal(err)
	}
	f.wantMissing()
	f.look(f.ada, f.warehouse, "MRR")
	f.wantMissing()
	var kept int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM context_lookups`).Scan(&kept); err != nil || kept != 1 {
		t.Errorf("%d are kept, %v", kept, err)
	}
}

func TestLookingUpAtOnce(t *testing.T) {
	f := newFixture(t)
	words := []string{"churn", "lead", "mrr", "region", "seat", "trial"}
	backwards := slices.Clone(words)
	slices.Reverse(backwards)
	var wg sync.WaitGroup
	for i := range 20 {
		order := words
		if i%2 == 1 {
			order = backwards
		}
		wg.Go(func() { f.look(f.ben, f.production, order...) })
	}
	wg.Wait()
	var want []string
	for _, w := range words {
		want = append(want, w+", Production, 20 by 1")
	}
	f.wantMissing(want...)
}

func TestOwnEntriesDontFillAGap(t *testing.T) {
	f := newFixture(t)
	f.mustSave(f.ben, word("Churn"))
	f.mustSave(f.vera, word("churn"))
	note := word("Churn")
	note.Type = preference
	f.mustCreate(note)
	f.look(f.ben, f.production, "churn")
	f.look(f.ben, f.production, "churn")
	f.wantMissing("churn, Production, 2 by 1, Ben's, Vera's")
}

func TestWhatIsntCounted(t *testing.T) {
	f := newFixture(t)
	f.mustCreate(word("Region"))
	var logged bytes.Buffer
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	t.Cleanup(func() { slog.SetDefault(before) })
	for range 2 {
		// Neither what's defined, nor what isn't a word, such as someone's address.
		f.look(f.ben, f.production, "regions", "2026", "ann@example.com", "a\x00b")
		// On the website, people see for themselves that it isn't there.
		f.find(f.ben, f.production, "churn")
	}
	f.wantMissing()
	if logged.Len() > 0 {
		t.Errorf("it logged %s", &logged)
	}

	// Nobody fills the table.
	for i := range 60 {
		var words []string
		for j := range 10 {
			words = append(words, strings.Repeat(string(rune('a'+j)), 3)+strings.Repeat(string(rune('a'+i%26)), 2+i/26))
		}
		f.look(f.ben, "", words...)
	}
	var kept int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM context_lookups`).Scan(&kept); err != nil || kept != 500 {
		t.Errorf("%d are kept, %v", kept, err)
	}
}

func TestMissingWordsAreForAdmins(t *testing.T) {
	f := newFixture(t)
	_, err := f.ListMissingContext(f.ben, connect.NewRequest(&glintv1.ListMissingContextRequest{}))
	wantCode(t, err, connect.CodePermissionDenied, "")
	_, err = f.DismissMissingWord(f.ben, connect.NewRequest(&glintv1.DismissMissingWordRequest{Word: "churn"}))
	wantCode(t, err, connect.CodePermissionDenied, "")
	_, err = f.DismissMissingWord(f.ada, connect.NewRequest(&glintv1.DismissMissingWordRequest{Word: " "}))
	wantCode(t, err, connect.CodeInvalidArgument, "")
}
