package search

import (
	"slices"
	"strings"
	"testing"
)

func TestMatching(t *testing.T) {
	for _, tt := range []struct {
		query, name string
		want        how
		piece       string
	}{
		{"revenue", "Monthly Revenue", whole, "Revenue"},
		{"rev", "Monthly Revenue", start, "Rev"},
		{"venue", "Monthly Revenue", inside, "venue"},
		// Capitals, accents, however they're typed, and apostrophes.
		{"cafe", "Café sales", whole, "Café"},
		{"cafe", "Cafe\u0301 sales", whole, "Cafe\u0301"},
		{"CAFÉ", "cafe sales", whole, "cafe"},
		{"adas", "Ada’s Folder", whole, "Ada’s"},
		{"احمد", "مبيعات أحمد", whole, "أحمد"},
		{"売上", "月次売上報告", inside, "売上"},
		{"items", "order_items", whole, "items"},
		// Typos: missing, extra, wrong, and swapped letters.
		{"revnue", "Monthly Revenue", typo, "Revenue"},
		{"reveenue", "Monthly Revenue", typo, "Revenue"},
		{"slaes", "Sales by month", typo, "Sales"},
		{"cutsomers", "Active Customers", typo, "Customers"},
		{"cutsomres", "Active Customers", typo, "Customers"},
		{"dashbord", "Sales dashboard", typo, "dashboard"},
		{"chrun", "Churn rate", typo, "Churn"},
		{"regoin", "By region", typo, "region"},
		{"revn", "Monthly Revenue", typoStart, "Reven"},
		// Too different, too short, or a wrong first letter.
		{"rvne", "Monthly Revenue", no, ""},
		{"mrt", "MRR", no, ""},
		{"tevenue", "Monthly Revenue", no, ""},
		{"revenue", "Reviews", no, ""},
		{"sales", "Salaries", no, ""},
		// Another year isn't a typo.
		{"2025", "Budget 2026", no, ""},
		// One letter only starts a word.
		{"r", "Monthly Revenue", start, "R"},
		{"v", "Monthly Revenue", no, ""},
	} {
		typed := split(tt.query)
		if len(typed) != 1 {
			t.Fatalf("%q is %d words", tt.query, len(typed))
		}
		if got, piece := find(typed[0], tt.name, split(tt.name)); got != tt.want || piece != tt.piece {
			t.Errorf("%q in %q: got %d %q, want %d %q", tt.query, tt.name, got, piece, tt.want, tt.piece)
		}
	}
}

func TestSplitSurvivesAnything(t *testing.T) {
	for _, s := range []string{"", " ", "%_\\", "\xff\xfe", "a\xffb", "\u0301", "'", "👩‍👩‍👧 ok", "ﬁne", "½", strings.Repeat("é", 500)} {
		for _, w := range split(s) {
			w.piece(s, 0, len(w.folded))
			find(w, s, split(s))
		}
		matchText(split(s), text{name: s, description: s, folder: s, contents: []string{s}})
	}
}

func TestMatchingAnItem(t *testing.T) {
	overview := text{
		name: "Overview", folder: "Finance", description: "How the business is doing",
		contents: []string{"Refunds", "Revenue by city", "Revenue"},
	}
	get := func(query string, in text) (match, bool) { return matchText(split(query), in) }
	for query, want := range map[string]bool{
		"overview": true, "view over": true, "overview finance": true, "finance overview refunds": true,
		// Only its folder matches, or one word doesn't.
		"finance": false, "overview payroll": false,
	} {
		if _, ok := get(query, overview); ok != want {
			t.Errorf("%q: got %v", query, ok)
		}
	}

	// The name says why by itself.
	if m, _ := get("overview", overview); m.content != "" || m.description != "" || !slices.Equal(m.pieces, []string{"Overview"}) {
		t.Errorf("got %+v", m)
	}
	// Otherwise the chart that matches best does, or the description.
	if m, _ := get("revenue", overview); m.content != "Revenue by city" || m.moreContents != 1 || m.description != "" {
		t.Errorf("got %+v", m)
	}
	if m, _ := get("revnue city", overview); m.content != "Revenue by city" || m.moreContents != 1 || !slices.Equal(m.pieces, []string{"Revenue", "city"}) {
		t.Errorf("got %+v", m)
	}
	if m, _ := get("business", overview); m.description != "How the business is doing" || m.content != "" {
		t.Errorf("got %+v", m)
	}
	// Its folder matching exactly doesn't hide that its name matches with a typo.
	if _, ok := get("revenue", text{name: "Revenu 2", folder: "Revenue"}); !ok {
		t.Error("the name's typo was ignored")
	}
}

func TestExcerpt(t *testing.T) {
	long := strings.Repeat("before ", 30) + "the needle here " + strings.Repeat("after ", 60)
	got := excerpt(long, "needle")
	if !strings.HasPrefix(got, "…before") || !strings.HasSuffix(got, "after…") || !strings.Contains(got, "the needle here") || len(got) > 170 {
		t.Errorf("got %q", got)
	}
	if got := excerpt("a  short\none", "short"); got != "a short one" {
		t.Errorf("got %q", got)
	}
	if got := excerpt(strings.Repeat("売", 300), "売"); !strings.HasSuffix(got, "売…") {
		t.Errorf("got %q", got)
	}
}

func TestBestFirst(t *testing.T) {
	items := []item{
		{Name: "Sales", Description: "Where revenue comes from"},
		{Name: "Revneue"},
		{Name: "Prerevenue"},
		{Name: "Revenues"},
		{Name: "Revenue by city"},
		{Name: "Overview", Contents: []string{"Revenue"}},
		{Name: "Revenue"},
		{Name: "Payroll", Path: []string{"Revenue"}},
	}
	for i := range items {
		// Changed later the further down, so ties go to Overview over Sales.
		items[i].UpdatedAt = items[i].UpdatedAt.AddDate(0, 0, i)
	}
	var got []string
	for _, r := range rank(split("revenue"), items) {
		got = append(got, r.Name)
	}
	want := []string{"Revenue", "Revenue by city", "Revenues", "Prerevenue", "Overview", "Sales", "Revneue"}
	if !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}
