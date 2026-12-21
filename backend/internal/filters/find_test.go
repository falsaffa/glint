package filters

import (
	"fmt"
	"strings"
	"sync"
	"testing"
)

// describe writes a target as place | column | period | SQL. Periods are in
// interval notation: [2026-01-01, 2026-02-01) includes the first day and not the
// second. A period Glint can't put into words is ?.
func describe(t Target) string {
	return strings.Join([]string{t.Place, t.Column, describeRange(t.Written), t.WrittenSQL}, " | ")
}

func describeRange(r *Range) string {
	switch {
	case r == nil:
		return "?"
	case r.AllTime:
		return "all time"
	case r.Relative != nil:
		if r.Relative.Kind == Last {
			return fmt.Sprintf("last %d %s", r.Relative.Count, r.Relative.Unit)
		}
		return fmt.Sprintf("%s %s", r.Relative.Kind, r.Relative.Unit)
	}
	from, to := "(…", "…)"
	if r.From != nil {
		from = map[bool]string{true: "[", false: "("}[r.From.Inclusive] + r.From.Value
	}
	if r.To != nil {
		to = r.To.Value + map[bool]string{true: "]", false: ")"}[r.To.Inclusive]
	}
	return from + ", " + to
}

var orders = Tables{
	{"public", "orders"}: {
		"id": "bigint", "created_at": "timestamp with time zone", "ordered_on": "date",
		"status": "text", "note_date": "text", "total": "numeric(12,2)",
	},
	{"public", "refunds"}: {"id": "bigint", "order_id": "bigint", "created_at": "timestamp without time zone"},
}

func TestFindingTimeConditions(t *testing.T) {
	tests := []struct {
		name string
		sql  string
		want []string
	}{
		{
			name: "since",
			sql:  `SELECT * FROM orders WHERE created_at >= '2026-01-01'`,
			want: []string{"main query | created_at | [2026-01-01, …) | created_at >= '2026-01-01'"},
		},
		{
			name: "after",
			sql:  `SELECT * FROM orders WHERE created_at > '2026-01-01'`,
			want: []string{"main query | created_at | (2026-01-01, …) | created_at > '2026-01-01'"},
		},
		{
			name: "two conditions on one column are one target",
			sql:  `SELECT * FROM orders WHERE created_at >= '2026-01-01' AND status = 'paid' AND created_at < '2026-02-01'`,
			want: []string{"main query | created_at | [2026-01-01, 2026-02-01) | created_at >= '2026-01-01' AND created_at < '2026-02-01'"},
		},
		{
			name: "between, with a typed literal",
			sql:  `SELECT * FROM orders WHERE ordered_on BETWEEN '2026-01-01' AND DATE '2026-01-31' AND status = 'paid'`,
			want: []string{"main query | ordered_on | [2026-01-01, 2026-01-31] | ordered_on BETWEEN '2026-01-01' AND DATE '2026-01-31'"},
		},
		{
			name: "on a day",
			sql:  `SELECT * FROM orders WHERE ordered_on = '2026-01-01'`,
			want: []string{"main query | ordered_on | [2026-01-01, 2026-01-01] | ordered_on = '2026-01-01'"},
		},
		{
			name: "the column on the right",
			sql:  `SELECT * FROM orders WHERE '2026-01-01' <= created_at`,
			want: []string{"main query | created_at | [2026-01-01, …) | '2026-01-01' <= created_at"},
		},
		{
			name: "times, with and without offsets",
			sql:  `SELECT * FROM orders WHERE created_at >= '2026-01-01 09:30+2' AND created_at < '2026-01-02T00:00:00.5'::timestamptz`,
			want: []string{"main query | created_at | [2026-01-01T09:30:00+02:00, 2026-01-02T00:00:00.5) | created_at >= '2026-01-01 09:30+2' AND created_at < '2026-01-02T00:00:00.5'::timestamptz"},
		},
		{
			name: "last 30 days",
			sql:  `SELECT * FROM orders WHERE created_at >= now() - interval '30 days'`,
			want: []string{"main query | created_at | last 30 day | created_at >= now() - interval '30 days'"},
		},
		{
			name: "last 2 weeks, written as a cast",
			sql:  `SELECT * FROM orders WHERE created_at >= current_timestamp - '2 weeks'::interval`,
			want: []string{"main query | created_at | last 2 week | created_at >= current_timestamp - '2 weeks'::interval"},
		},
		{
			name: "this month",
			sql:  `SELECT * FROM orders WHERE created_at >= date_trunc('month', current_date)`,
			want: []string{"main query | created_at | this month | created_at >= date_trunc('month', current_date)"},
		},
		{
			name: "this quarter, with an end",
			sql: `SELECT * FROM orders WHERE created_at >= date_trunc('quarter', now())
				AND created_at < date_trunc('quarter', now()) + interval '3 months'`,
			want: []string{"main query | created_at | this quarter | created_at >= date_trunc('quarter', now()) AND created_at < date_trunc('quarter', now()) + interval '3 months'"},
		},
		{
			name: "today",
			sql:  `SELECT * FROM orders WHERE created_at >= current_date`,
			want: []string{"main query | created_at | this day | created_at >= current_date"},
		},
		{
			name: "previous month",
			sql: `SELECT * FROM orders WHERE created_at >= date_trunc('month', now()) - interval '1 month'
				AND created_at < date_trunc('month', now())`,
			want: []string{"main query | created_at | previous month | created_at >= date_trunc('month', now()) - interval '1 month' AND created_at < date_trunc('month', now())"},
		},
		{
			name: "a time Glint can't put into words",
			sql:  `SELECT * FROM orders WHERE created_at >= current_date - extract(dow FROM current_date)::int`,
			want: []string{"main query | created_at | ? | created_at >= current_date - extract(dow FROM current_date)::int"},
		},
		{
			name: "days before today aren't quite the last N days",
			sql:  `SELECT * FROM orders WHERE ordered_on >= current_date - 30`,
			want: []string{"main query | ordered_on | ? | ordered_on >= current_date - 30"},
		},
		{
			name: "two starts can't be put into words",
			sql:  `SELECT * FROM orders WHERE created_at >= '2026-01-01' AND created_at > '2026-02-01'`,
			want: []string{"main query | created_at | ? | created_at >= '2026-01-01' AND created_at > '2026-02-01'"},
		},
		{
			name: "a plain string counts when the schema says the column holds times",
			sql:  `SELECT * FROM orders WHERE created_at > 'yesterday'`,
			want: []string{"main query | created_at | ? | created_at > 'yesterday'"},
		},
		{
			name: "a plain string doesn't count without the schema",
			sql:  `SELECT * FROM unknown_table WHERE created_at > 'yesterday'`,
		},
		{
			name: "a date in a text column isn't a time",
			sql:  `SELECT * FROM orders WHERE note_date >= '2026-01-01'`,
		},
		{
			name: "other comparisons aren't times",
			sql:  `SELECT * FROM orders WHERE total > 100 AND status = 'paid' AND id IN (1, 2) AND created_at IS NOT NULL`,
		},
		{
			name: "comparisons between columns aren't offered",
			sql:  `SELECT * FROM orders o JOIN refunds r ON r.order_id = o.id WHERE r.created_at > o.created_at`,
		},
		{
			name: "inside OR or NOT isn't offered",
			sql:  `SELECT * FROM orders WHERE created_at >= '2026-01-01' OR status = 'open' AND NOT (ordered_on < '2026-01-01')`,
		},
		{
			name: "inside CASE isn't offered",
			sql:  `SELECT * FROM orders WHERE CASE WHEN created_at >= '2026-01-01' THEN true ELSE false END`,
		},
		{
			name: "a subquery for a value isn't offered",
			sql:  `SELECT * FROM orders WHERE created_at >= (SELECT max(created_at) FROM refunds)`,
		},
		{
			name: "aliases, casts, and functions on the column",
			sql: `SELECT * FROM orders o
				WHERE o.created_at::date >= '2026-01-01' AND date_trunc('day', o.created_at) < '2026-03-01'
				AND (o.ordered_on) <= '2026-02-01'`,
			want: []string{
				"main query | o.created_at::date | [2026-01-01, …) | o.created_at::date >= '2026-01-01'",
				"main query | date_trunc('day', o.created_at) | (…, 2026-03-01) | date_trunc('day', o.created_at) < '2026-03-01'",
				"main query | (o.ordered_on) | (…, 2026-02-01] | (o.ordered_on) <= '2026-02-01'",
			},
		},
		{
			name: "comments, parentheses, and the clauses after WHERE",
			sql: `SELECT status, count(*) FROM orders
				WHERE (created_at >= /* from */ '2026-01-01') -- the start
				AND status <> 'void'
				GROUP BY 1 ORDER BY 2 DESC LIMIT 5`,
			want: []string{"main query | created_at | [2026-01-01, …) | created_at >= /* from */ '2026-01-01'"},
		},
		{
			name: "text before the condition that isn't ASCII",
			sql:  `SELECT 'café ☕' AS label FROM orders WHERE created_at >= '2026-01-01'`,
			want: []string{"main query | created_at | [2026-01-01, …) | created_at >= '2026-01-01'"},
		},
		{
			name: "every place a condition can be",
			sql: `WITH recent AS (
					SELECT * FROM refunds WHERE created_at >= now() - interval '7 days'
				)
				SELECT o.id, (SELECT count(*) FROM refunds x WHERE x.order_id = o.id AND x.created_at < '2026-06-01')
				FROM orders o
				JOIN recent r ON r.order_id = o.id AND r.created_at >= '2026-01-01'
				JOIN (SELECT * FROM refunds WHERE created_at > '2026-02-01') big ON big.order_id = o.id
				WHERE o.created_at >= '2026-01-01'
				AND o.id IN (SELECT order_id FROM refunds WHERE created_at <= '2026-12-31')
				GROUP BY o.id HAVING max(o.created_at) >= '2026-03-01'
				UNION ALL
				SELECT id, 0 FROM orders WHERE ordered_on = '2026-05-05'`,
			want: []string{
				"CTE recent | created_at | last 7 day | created_at >= now() - interval '7 days'",
				"part 1 of the UNION › subquery on line 4 | x.created_at | (…, 2026-06-01) | x.created_at < '2026-06-01'",
				"part 1 of the UNION, joining r | r.created_at | [2026-01-01, …) | r.created_at >= '2026-01-01'",
				"part 1 of the UNION › subquery big | created_at | (2026-02-01, …) | created_at > '2026-02-01'",
				"part 1 of the UNION | o.created_at | [2026-01-01, …) | o.created_at >= '2026-01-01'",
				"part 1 of the UNION › subquery on line 9 | created_at | (…, 2026-12-31] | created_at <= '2026-12-31'",
				"part 1 of the UNION, in HAVING | max(o.created_at) | [2026-03-01, …) | max(o.created_at) >= '2026-03-01'",
				"part 2 of the UNION | ordered_on | [2026-05-05, 2026-05-05] | ordered_on = '2026-05-05'",
			},
		},
		{
			name: "a subquery in FROM without an alias",
			sql:  "SELECT * FROM (\n SELECT * FROM orders WHERE created_at >= '2026-01-01'\n)",
			want: []string{"subquery in FROM on line 2 | created_at | [2026-01-01, …) | created_at >= '2026-01-01'"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res := Find(tt.sql, orders)
			if res.Unreadable != "" {
				t.Fatalf("unreadable: %s", res.Unreadable)
			}
			var got []string
			for _, target := range res.Targets {
				got = append(got, describe(target))
				var texts []string
				for _, c := range target.Conditions {
					texts = append(texts, tt.sql[c.Start:c.End])
				}
				if joined := strings.Join(texts, " AND "); joined != target.WrittenSQL {
					t.Errorf("conditions %q don't match the written SQL %q", joined, target.WrittenSQL)
				}
			}
			if strings.Join(got, "\n") != strings.Join(tt.want, "\n") {
				t.Errorf("got\n\t%s\nwant\n\t%s", strings.Join(got, "\n\t"), strings.Join(tt.want, "\n\t"))
			}
		})
	}
}

func TestTargetsKeepTheirKeys(t *testing.T) {
	before := Find(`SELECT * FROM orders o WHERE o.created_at >= '2026-01-01'`, orders)
	after := Find(`-- moved down a line
		SELECT * FROM orders o WHERE status = 'paid' AND O.Created_At >= now() - interval '3 months'`, orders)
	if name := after.Targets[0].ColumnName; name != "created_at" {
		t.Errorf("the column's name is %q", name)
	}
	if before.Targets[0].Key != after.Targets[0].Key {
		t.Errorf("the key changed from %q to %q", before.Targets[0].Key, after.Targets[0].Key)
	}

	inCTE := Find(`WITH a AS (SELECT * FROM orders WHERE created_at >= '2026-01-01'),
		b AS (SELECT * FROM orders WHERE created_at >= '2026-01-01') SELECT * FROM a, b`, orders)
	if len(inCTE.Targets) != 2 || inCTE.Targets[0].Key == inCTE.Targets[1].Key {
		t.Errorf("conditions in different CTEs should be different targets: %+v", inCTE.Targets)
	}
}

func TestSQLThatCantBeFiltered(t *testing.T) {
	tests := map[string]string{
		`SELECT * FROM orders WHERE`:                         "Glint couldn't read this SQL: syntax error at end of input.",
		`SELECT * FROM orders WHERE created_at > $1`:         "This SQL already uses parameters such as $1, so Glint can't add filters to it.",
		`DELETE FROM orders WHERE created_at < '2020-01-01'`: "Only SELECT queries can have filters.",
		`SELECT 1; SELECT 2`:                                 "Filters only work with a single statement.",
		"  -- nothing\n":                                     "",
	}
	for sql, want := range tests {
		res := Find(sql, nil)
		if res.Unreadable != want || len(res.Targets) != 0 {
			t.Errorf("%q: got %q and %d targets, want %q", sql, res.Unreadable, len(res.Targets), want)
		}
	}
}

func TestFindingIsSafeToRunAtOnce(t *testing.T) {
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			for range 20 {
				res := Find(`SELECT * FROM orders WHERE created_at >= '2026-01-01'`, orders)
				if len(res.Targets) != 1 {
					t.Error("missing target")
				}
			}
		})
	}
	wg.Wait()
}
