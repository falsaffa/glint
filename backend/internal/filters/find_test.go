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
		"is_paid": "boolean", "region": "character varying(20)", "kind": "order_kind", "tags": "text[]",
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
			res := Find(Postgres, tt.sql, orders)
			if res.Unreadable != "" {
				t.Fatalf("unreadable: %s", res.Unreadable)
			}
			var got []string
			for _, target := range res.Targets {
				if target.Kind != Date {
					continue // See TestFindingOtherKinds.
				}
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
	before := Find(Postgres, `SELECT * FROM orders o WHERE o.created_at >= '2026-01-01'`, orders)
	after := Find(Postgres, `-- moved down a line
		SELECT * FROM orders o WHERE status = 'paid' AND O.Created_At >= now() - interval '3 months'`, orders)
	// The date target is second now, after status.
	if len(after.Targets) != 2 || after.Targets[1].Kind != Date {
		t.Fatalf("found %d targets", len(after.Targets))
	}
	if name := after.Targets[1].ColumnName; name != "created_at" {
		t.Errorf("the column's name is %q", name)
	}
	if before.Targets[0].Key != after.Targets[1].Key {
		t.Errorf("the key changed from %q to %q", before.Targets[0].Key, after.Targets[1].Key)
	}

	inCTE := Find(Postgres, `WITH a AS (SELECT * FROM orders WHERE created_at >= '2026-01-01'),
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
		res := Find(Postgres, sql, nil)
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
				res := Find(Postgres, `SELECT * FROM orders WHERE created_at >= '2026-01-01'`, orders)
				if len(res.Targets) != 1 {
					t.Error("missing target")
				}
			}
		})
	}
	wg.Wait()
}

// describeKind writes a target of any kind as place | column | kind | value | SQL.
func describeKind(t Target) string {
	value := "?"
	switch {
	case t.Kind == Date:
		value = describeRange(t.Written)
	case t.WrittenText != nil:
		value = strings.Join(t.WrittenText.Values, ", ")
		if t.WrittenText.Negated {
			value = "not " + value
		}
	case t.WrittenNumber != nil:
		r := t.WrittenNumber
		from, to := "(…", "…)"
		if r.From != nil {
			from = map[bool]string{true: "[", false: "("}[r.From.Inclusive] + r.From.Value
		}
		if r.To != nil {
			to = r.To.Value + map[bool]string{true: "]", false: ")"}[r.To.Inclusive]
		}
		value = from + ", " + to
	case t.WrittenBool != nil:
		value = fmt.Sprint(t.WrittenBool.Value)
		if t.WrittenBool.OrEmpty {
			value += " or empty"
		}
	}
	return strings.Join([]string{t.Place, t.Column, string(t.Kind), value, t.WrittenSQL}, " | ")
}

func TestFindingOtherKinds(t *testing.T) {
	tests := []struct {
		name   string
		sql    string
		tables Tables
		want   []string
	}{
		{
			name: "text",
			sql:  `SELECT * FROM orders WHERE status = 'paid' AND region IN ('North', 'South') AND kind NOT IN ('test')`,
			want: []string{
				"main query | status | text | paid | status = 'paid'",
				"main query | region | text | North, South | region IN ('North', 'South')",
				"main query | kind | text | not test | kind NOT IN ('test')",
			},
		},
		{
			name: "values left out one at a time",
			sql:  `SELECT * FROM orders WHERE status <> 'void' AND status != 'test'`,
			want: []string{"main query | status | text | not void, test | status <> 'void' AND status != 'test'"},
		},
		{
			name: "numbers",
			sql:  `SELECT * FROM orders WHERE total >= 10 AND total < 99.5 AND id IN (1, 2) AND 5 < id`,
			want: []string{
				"main query | total | number | [10, 99.5) | total >= 10 AND total < 99.5",
				"main query | id | number | ? | id IN (1, 2) AND 5 < id",
			},
		},
		{
			name: "between and equals",
			sql:  `SELECT * FROM orders o JOIN refunds r ON r.order_id = 7 WHERE o.total BETWEEN 1 AND 9`,
			want: []string{
				"main query, joining r | r.order_id | number | [7, 7] | r.order_id = 7",
				"main query | o.total | number | [1, 9] | o.total BETWEEN 1 AND 9",
			},
		},
		{
			name: "the column's type decides",
			sql:  `SELECT * FROM orders WHERE status = '1' AND total = '5' AND is_paid = 't'`,
			want: []string{
				"main query | status | text | 1 | status = '1'",
				"main query | total | number | [5, 5] | total = '5'",
				"main query | is_paid | boolean | true | is_paid = 't'",
			},
		},
		{
			name: "without the schema, the value decides",
			sql:  `SELECT * FROM somewhere WHERE a = 'x' AND b = 3 AND c = true AND d::int = '4'`,
			want: []string{
				"main query | a | text | x | a = 'x'",
				"main query | b | number | [3, 3] | b = 3",
				"main query | c | boolean | true | c = true",
				"main query | d::int | number | [4, 4] | d::int = '4'",
			},
		},
		{
			name: "true and false",
			sql: `SELECT * FROM orders o WHERE o.is_paid AND NOT refunded AND shipped IS NOT TRUE
				AND gift IS FALSE AND rush <> true`,
			tables: Tables{{"public", "orders"}: {"is_paid": "boolean", "refunded": "boolean", "shipped": "boolean", "gift": "boolean", "rush": "boolean"}},
			want: []string{
				"main query | o.is_paid | boolean | true | o.is_paid",
				"main query | refunded | boolean | false | NOT refunded",
				"main query | shipped | boolean | false or empty | shipped IS NOT TRUE",
				"main query | gift | boolean | false | gift IS FALSE",
				"main query | rush | boolean | false | rush <> true",
			},
		},
		{
			name: "functions and casts on the column",
			sql:  `SELECT * FROM orders WHERE lower(status) = 'paid' AND length(region) > 3 AND total::int >= 5`,
			want: []string{
				"main query | lower(status) | text | paid | lower(status) = 'paid'",
				"main query | length(region) | number | (3, …) | length(region) > 3",
				"main query | total::int | number | [5, …) | total::int >= 5",
			},
		},
		{
			name: "a date in a text column is text, and can't be compared as more or less",
			sql:  `SELECT * FROM orders WHERE note_date = '2026-01-01' AND note_date >= '2026-02-01'`,
			want: []string{"main query | note_date | text | 2026-01-01 | note_date = '2026-01-01'"},
		},
		{
			name: "dates and other kinds on one query",
			sql:  `SELECT * FROM orders WHERE created_at >= '2026-01-01' AND status = 'paid'`,
			want: []string{
				"main query | created_at | date | [2026-01-01, …) | created_at >= '2026-01-01'",
				"main query | status | text | paid | status = 'paid'",
			},
		},
		{
			name: "what isn't offered",
			sql: `SELECT * FROM orders o JOIN refunds r ON r.order_id = o.id
				WHERE (status = 'a' OR status = 'b') AND NOT (total > 5) AND status LIKE 'p%' AND tags = '{a}'
				AND status = upper('x') AND total > (SELECT 1) AND status < 'm' AND total = 'abc' AND status = 5
				AND is_paid = 3 AND total IS NULL AND region = NULL AND is_paid IS UNKNOWN AND created_at <> now()`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tables := tt.tables
			if tables == nil {
				tables = orders
			}
			res := Find(Postgres, tt.sql, tables)
			if res.Unreadable != "" {
				t.Fatalf("unreadable: %s", res.Unreadable)
			}
			var got []string
			for _, target := range res.Targets {
				got = append(got, describeKind(target))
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

func TestOneColumnWithTwoKindsIsTwoTargets(t *testing.T) {
	res := Find(Postgres, `SELECT * FROM somewhere WHERE x >= '2026-01-01' AND x <> 'none'`, nil)
	var keys []string
	for _, target := range res.Targets {
		keys = append(keys, target.Key+" "+string(target.Kind))
	}
	if want := "main/where/x date\nmain/where/x#text text"; strings.Join(keys, "\n") != want {
		t.Errorf("got %q, want %q", keys, want)
	}
}

func TestTargetsKnowTheirTableColumn(t *testing.T) {
	sql := `WITH recent AS (SELECT * FROM orders WHERE region = 'north')
SELECT * FROM recent r JOIN orders o ON o.id = r.id
WHERE o.status = 'paid' AND lower(o.region) = 'south' AND r.kind = 'web' AND NOT o.is_paid`
	want := map[string]string{
		"region":          "public.orders.region",
		"o.status":        "public.orders.status",
		"lower(o.region)": "",
		"r.kind":          "",
		"o.is_paid":       "public.orders.is_paid",
	}
	found := Find(Postgres, sql, orders)
	if len(found.Targets) != len(want) {
		t.Fatalf("found %+v", found.Targets)
	}
	for _, target := range found.Targets {
		got := ""
		if s := target.Source; s != nil {
			got = s.Table.Schema + "." + s.Table.Name + "." + s.Column
		}
		if got != want[target.Column] {
			t.Errorf("%s: got %q, want %q", target.Column, got, want[target.Column])
		}
	}
}
