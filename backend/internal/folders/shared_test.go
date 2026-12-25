package folders_test

import (
	"context"
	"slices"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/auth"
)

// shared lists what's shared with a user, as "kind name, by".
func (f *fixture) shared(t *testing.T, ctx context.Context) []string {
	t.Helper()
	res, err := f.ListShared(ctx, connect.NewRequest(&glintv1.ListSharedRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, s := range res.Msg.Items {
		out = append(out, s.Kind.String()+" "+s.Name+", "+s.SharedBy)
	}
	return out
}

func TestSharedWithMe(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	analysts := f.groupOf(t, "Analysts", ben)

	// Ada's own folder isn't shared with her, and Everyone's grants count for nobody.
	finance := f.create(t, ada, "", "Finance")
	sales := f.create(t, ada, "", "Sales")
	if err := f.share(t, ada, sales.Id, grant(f.everyoneGroup(t), viewer)); err != nil {
		t.Fatal(err)
	}
	f.create(t, ben, "", "Ben's own")
	if got := f.shared(t, ada); len(got) != 0 {
		t.Errorf("Ada has %q shared with her", got)
	}
	if got := f.shared(t, ben); len(got) != 0 {
		t.Errorf("Ben has %q shared with him", got)
	}

	// Shared with him and with his group, it's listed once.
	if err := f.share(t, ada, finance.Id, grant(user(ben), viewer), grant(analysts, viewer)); err != nil {
		t.Fatal(err)
	}
	var chartID string
	if err := f.pool.QueryRow(t.Context(), `INSERT INTO charts (folder_id, name, sql, config) VALUES ($1, 'Revenue', '', '{"type": "pie"}') RETURNING id`, sales.Id).Scan(&chartID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(t.Context(), `INSERT INTO chart_grants (chart_id, group_id, level, granted_by) VALUES ($1, $2, 1, $3)`,
		chartID, analysts.GetGroupId(), auth.CurrentUser(ada).ID); err != nil {
		t.Fatal(err)
	}
	var adas string
	for _, folder := range f.list(t, ada) {
		if folder.MyFolder {
			adas = folder.Id
		}
	}
	if err := f.share(t, ada, adas, grant(user(ben), viewer)); err != nil {
		t.Fatal(err)
	}
	want := []string{"SHARED_KIND_FOLDER ada’s Folder, ada", "SHARED_KIND_CHART Revenue, ada", "SHARED_KIND_FOLDER Finance, ada"}
	if got := f.shared(t, ben); !slices.Equal(got, want) {
		t.Errorf("Ben has %q, want %q", got, want)
	}

	// Raising a grant keeps its date, so the order stays.
	if err := f.share(t, ada, finance.Id, grant(user(ben), editor)); err != nil {
		t.Fatal(err)
	}
	if got := f.shared(t, ben); !slices.Equal(got, want) {
		t.Errorf("after raising Finance, Ben has %q", got)
	}
}

func TestDocumentsAreSharedWithMe(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	ben := f.as(t, "ben", auth.RoleEditor)
	sales := f.create(t, ada, "", "Sales")
	var documentID string
	if err := f.pool.QueryRow(t.Context(), `INSERT INTO documents (folder_id, name) VALUES ($1, 'Why refunds rose') RETURNING id`, sales.Id).Scan(&documentID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(t.Context(), `INSERT INTO document_grants (document_id, user_id, level, granted_by) VALUES ($1, $2, 1, $3)`,
		documentID, auth.CurrentUser(ben).ID, auth.CurrentUser(ada).ID); err != nil {
		t.Fatal(err)
	}
	want := []string{"SHARED_KIND_DOCUMENT Why refunds rose, ada"}
	if got := f.shared(t, ben); !slices.Equal(got, want) {
		t.Errorf("Ben has %q, want %q", got, want)
	}
}
