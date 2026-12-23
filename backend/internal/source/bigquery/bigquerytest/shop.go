package bigquerytest

import (
	"cmp"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type order struct{ status, country, day string }

var orders = []order{
	{"paid", "Germany", "2026-11-03"}, {"paid", "Germany", "2026-11-17"}, {"paid", "Japan", "2026-12-01"},
	{"paid", "Japan", "2026-12-08"}, {"refunded", "Germany", "2026-12-09"}, {"refunded", "Kuwait", "2026-12-11"},
	{"open", "Kuwait", "2026-12-15"},
}

// Shop is a server with a small shop in it, for the browser tests. It answers
// "SELECT … FROM shop.orders … GROUP BY <column>" with a count for each value,
// after conditions on status, country, and ordered_on. Other SQL is refused as
// BigQuery refuses a name it doesn't know.
func Shop() *Server {
	s := New()
	day := []Field{{Name: "event", Type: "STRING"}, {Name: "device", Type: "RECORD", Fields: []Field{{Name: "category", Type: "STRING"}}}}
	s.Tables = []Table{
		{Dataset: "shop", Name: "orders", Description: "One row for each order", Fields: []Field{
			{Name: "id", Type: "INTEGER", Mode: "REQUIRED"}, {Name: "status", Type: "STRING"},
			{Name: "country", Type: "STRING"}, {Name: "ordered_on", Type: "DATE"},
		}},
		{Dataset: "shop", Name: "events_20261201", Fields: day},
		{Dataset: "shop", Name: "events_20261202", Fields: day},
	}
	s.Answer = answerShop
	return s
}

var (
	grouped    = regexp.MustCompile("(?is)^\\s*select\\b.*\\bfrom\\s+`?(?:" + Project + "\\.)?shop\\.orders\\b.*\\bgroup by\\s+(status|country)\\b")
	values     = regexp.MustCompile("(?is)^\\s*select distinct cast\\(`?(status|country)`? as string\\)")
	condition  = regexp.MustCompile(`(?i)\b(status|country|ordered_on)\s*(=|>=|<|<=|in)\s*(unnest\(@\w+\)|@\w+|'[^']*')`)
	limitBytes = regexp.MustCompile(`(?i)\bshop\.huge\b`)
)

func answerShop(r Request) Answer {
	// How Glint tests a connection.
	if r.SQL == "SELECT 1" {
		return Answer{Fields: []Field{{Name: "f0_", Type: "INTEGER"}}, Rows: [][]any{{"1"}}}
	}
	if limitBytes.MatchString(r.SQL) {
		return Answer{Fields: []Field{{Name: "n", Type: "INTEGER"}}, Bytes: 5 << 40}
	}
	var column string
	if m := grouped.FindStringSubmatch(r.SQL); m != nil {
		column = strings.ToLower(m[1])
	}
	list := values.FindStringSubmatch(r.SQL)
	if list != nil {
		column = strings.ToLower(list[1])
	}
	if column == "" {
		return Answer{Refusal: &Refusal{400, "invalidQuery", "Unrecognized name: nonsense at [1:8]"}}
	}
	counts := map[string]int{}
	for _, o := range orders {
		if list == nil && !o.meets(r) {
			continue
		}
		counts[o.value(column)]++
	}
	a := Answer{Fields: []Field{{Name: column, Type: "STRING"}, {Name: "orders", Type: "INTEGER"}}}
	for value, n := range counts {
		a.Rows = append(a.Rows, []any{value, strconv.Itoa(n)})
	}
	slices.SortFunc(a.Rows, func(x, y []any) int { return cmp.Compare(x[0].(string), y[0].(string)) })
	if list != nil {
		a.Fields = a.Fields[:1]
		for i := range a.Rows {
			a.Rows[i] = a.Rows[i][:1]
		}
	}
	return a
}

func (o order) value(column string) string {
	switch column {
	case "status":
		return o.status
	case "country":
		return o.country
	}
	return o.day
}

func (o order) meets(r Request) bool {
	for _, m := range condition.FindAllStringSubmatch(r.SQL, -1) {
		value, wanted := o.value(strings.ToLower(m[1])), []string{strings.Trim(m[3], "'")}
		if _, name, ok := strings.Cut(m[3], "@"); ok {
			p := r.Params[strings.TrimSuffix(name, ")")]
			wanted = append(slices.Clone(p.List), p.Text)
		}
		ok := false
		for _, w := range wanted {
			switch m[2] {
			case ">=":
				ok = ok || value >= w
			case "<":
				ok = ok || value < w
			case "<=":
				ok = ok || value <= w
			default:
				ok = ok || value == w
			}
		}
		if !ok {
			return false
		}
	}
	return true
}
