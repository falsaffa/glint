package search

import (
	"slices"
	"strings"
	"testing"
	"time"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

func TestStripMarkdown(t *testing.T) {
	for in, want := range map[string]string{
		"# Sales\n\nHow **we** _did_":                   "Sales How we did",
		"> - [x] Done\n> - [ ] Not `yet`":               "Done Not yet",
		"1. One\n2) Two\n* Three":                       "One Two Three",
		"See [the *plan*](https://a.example/x \"Hi\").": "See the plan .",
		"![A chart](https://a.example/x.png)":           "A chart",
		"```sql\nSELECT order_items\n```":               "SELECT order_items",
		"| City | Total |\n|:--|--:|\n| York | 3 |":     "City Total York 3",
		"Above\n\n---\n\nBelow ~~gone~~":                "Above Below gone",
		"2 * 3, -5, a - b, #1 and __init__":             "2 3, -5, a - b, #1 and init",
		"<b>HTML</b> stays":                             "<b>HTML</b> stays",
		"":                                              "",
	} {
		if got := stripMarkdown(in); got != want {
			t.Errorf("%q: got %q, want %q", in, got, want)
		}
	}
	// Nothing people can write makes it slow.
	for _, s := range []string{"[", "*", "_", "`", "> ", "- ", "![](", "[a](", "|", "\n", "\xff"} {
		began := time.Now()
		stripMarkdown(strings.Repeat(s, 10_000/len(s)))
		if took := time.Since(began); took > time.Second {
			t.Errorf("%q took %s", s, took)
		}
	}
}

func TestMatchingText(t *testing.T) {
	in := text{
		name: "Overview", description: "How we did", contents: []string{"Revenue"},
		texts: []string{"Hello", "## Targets\n\nWe aim for **steady** growth. See [the plan](https://hidden.example)."},
	}
	get := func(query string) match { m, _ := matchText(split(query), in); return m }
	if m := get("steady"); m.text != "Targets We aim for steady growth. See the plan." || !slices.Equal(m.pieces, []string{"steady"}) {
		t.Errorf("got %+v", m)
	}
	if m := get("targts"); !slices.Equal(m.pieces, []string{"Targets"}) {
		t.Errorf("got %+v", m)
	}
	// Its name, or a chart's title, says why instead.
	if m := get("overview"); m.text != "" {
		t.Errorf("got %+v", m)
	}
	if _, ok := matchText(split("hidden"), in); ok {
		t.Error("a link's address was searched")
	}
}

func TestDashboardTextIsFound(t *testing.T) {
	f := newFixture(t)
	d := f.dashboard(f.finance, "Overview", f.ada)
	f.exec(`INSERT INTO dashboard_texts (id, dashboard_id, markdown, grid_column, grid_row, width, height)
		VALUES (gen_random_uuid(), $1, '# Kangaroo **targets**', 0, 0, 32, 4)`, d)
	req := &glintv1.SearchRequest{Query: "kangraoo"}
	r := f.want(f.ada, req, "Overview")[0]
	if r.Id != d || r.TextMatch != "Kangaroo targets" || !slices.Equal(r.MatchedText, []string{"Kangaroo"}) {
		t.Errorf("got %v", r)
	}
	f.want(f.ben, req)
}

func TestChartHighlightIsFound(t *testing.T) {
	f := newFixture(t)
	c := f.chart(f.finance, "Weekly revenue", "", f.ada)
	f.exec(`UPDATE charts SET config = '{"type": "series", "highlights": [
		{"from": "2026-11-27", "to": "2026-11-27", "label": "Black Friday"},
		{"along": "y", "from": 95, "to": 105, "note": "Where the board wants weekly kangaroo sales"}
	]}' WHERE id = $1`, c)
	r := f.want(f.ada, &glintv1.SearchRequest{Query: "black friday"}, "Weekly revenue")[0]
	if r.Id != c || r.TextMatch != "Black Friday" {
		t.Errorf("got %v", r)
	}
	r = f.want(f.ada, &glintv1.SearchRequest{Query: "kangaroo"}, "Weekly revenue")[0]
	if r.TextMatch == "" || !slices.Equal(r.MatchedText, []string{"kangaroo"}) {
		t.Errorf("got %v", r)
	}
	f.want(f.ben, &glintv1.SearchRequest{Query: "black friday"})
	// A chart without any, or with something else there, still has its name.
	f.exec(`UPDATE charts SET config = '{"type": "series", "highlights": "none"}' WHERE id = $1`, c)
	f.want(f.ada, &glintv1.SearchRequest{Query: "weekly"}, "Weekly revenue")
}
