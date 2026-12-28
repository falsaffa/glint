package filters

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
)

var shop = func() Tables {
	columns := map[string]string{
		"id": "INT64", "ordered_on": "DATE", "local_at": "DATETIME", "created_at": "TIMESTAMP", "status": "STRING",
		"note_date": "STRING", "total": "NUMERIC(12, 2)", "ratio": "FLOAT64", "is_paid": "BOOL", "tags": "ARRAY<STRING>",
		"device": "STRUCT<category STRING>", "device.category": "STRING",
	}
	events := map[string]string{"event_name": "STRING", "event_date": "DATE"}
	return Tables{
		{"shop", "orders"}: columns, {"my-project.shop", "orders"}: columns,
		{"web", "events_*"}: events, {"my-project.web", "events_*"}: events,
	}
}()

func TestFindingInGoogleSQL(t *testing.T) {
	tests := []struct {
		name  string
		where string
		want  string // as describeKind, without the place and SQL
	}{
		{"since", "ordered_on >= '2026-01-01'", "ordered_on | date | [2026-01-01, …)"},
		{"two on one column", "ordered_on >= '2026-01-01' AND id > 0 AND ordered_on < '2026-02-01'", "ordered_on | date | [2026-01-01, 2026-02-01); id | number | (0, …)"},
		{"between, with typed dates", "ordered_on BETWEEN DATE '2026-01-01' AND DATE(2026, 1, 31)", "ordered_on | date | [2026-01-01, 2026-01-31]"},
		{"the column on the right", "TIMESTAMP('2026-01-01 09:30:00+02') <= created_at", "created_at | date | [2026-01-01T09:30:00+02:00, …)"},
		{"a cast date", "created_at < CAST('2026-01-01' AS TIMESTAMP)", "created_at | date | (…, 2026-01-01)"},
		{"last 30 days of a date", "ordered_on >= DATE_SUB(CURRENT_DATE(), INTERVAL 30 DAY)", "ordered_on | date | last 30 day"},
		{"last 7 days, as a number", "ordered_on >= CURRENT_DATE('Asia/Tokyo') - 7", "ordered_on | date | last 7 day"},
		{"last 3 months, with minus", "ordered_on >= CURRENT_DATE - INTERVAL 3 MONTH", "ordered_on | date | last 3 month"},
		{"last 48 hours aren't in words", "created_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 48 HOUR)", "created_at | date | ?"},
		{"last 30 days of a timestamp", "created_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 DAY)", "created_at | date | last 30 day"},
		{"midnight 30 days ago isn't quite 30 days", "created_at >= TIMESTAMP(DATE_SUB(CURRENT_DATE(), INTERVAL 30 DAY))", "created_at | date | ?"},
		{"today", "ordered_on >= CURRENT_DATE()", "ordered_on | date | this day"},
		{"this month", "created_at >= TIMESTAMP_TRUNC(CURRENT_TIMESTAMP(), MONTH)", "created_at | date | this month"},
		{"this month, from a date", "created_at >= TIMESTAMP(DATE_TRUNC(CURRENT_DATE(), MONTH), 'Asia/Tokyo')", "created_at | date | this month"},
		{"this week", "ordered_on >= DATE_TRUNC(CURRENT_DATE(), ISOWEEK)", "ordered_on | date | this week"},
		{"this week, from Monday", "ordered_on >= DATE_TRUNC(CURRENT_DATE(), WEEK(MONDAY))", "ordered_on | date | this week"},
		{"a week from Sunday isn't Glint's", "ordered_on >= DATE_TRUNC(CURRENT_DATE(), WEEK)", "ordered_on | date | ?"},
		{"nor one from Tuesday", "ordered_on >= DATE_TRUNC(CURRENT_DATE(), WEEK(TUESDAY))", "ordered_on | date | ?"},
		{
			"previous month", "ordered_on >= DATE_SUB(DATE_TRUNC(CURRENT_DATE(), MONTH), INTERVAL 1 MONTH) AND ordered_on < DATE_TRUNC(CURRENT_DATE(), MONTH)",
			"ordered_on | date | previous month",
		},
		{
			"previous month, the other way around", "ordered_on >= DATE_TRUNC(DATE_SUB(CURRENT_DATE(), INTERVAL 1 MONTH), MONTH) AND ordered_on < DATE_TRUNC(CURRENT_DATE(), MONTH)",
			"ordered_on | date | previous month",
		},
		{
			"this quarter, with an end", "ordered_on >= DATE_TRUNC(CURRENT_DATE(), QUARTER) AND ordered_on < DATE_ADD(DATE_TRUNC(CURRENT_DATE(), QUARTER), INTERVAL 1 QUARTER)",
			"ordered_on | date | this quarter",
		},
		{"a date in a text column isn't a time", "note_date >= '2026-01-01'", ""},
		{"functions and casts on the column", "DATE(created_at, 'Asia/Tokyo') = '2026-01-01' AND CAST(created_at AS DATE) > '2026-01-01' AND DATE_TRUNC(ordered_on, WEEK(MONDAY)) < '2026-01-01'",
			"DATE(created_at, 'Asia/Tokyo') | date | [2026-01-01, 2026-01-01]; CAST(created_at AS DATE) | date | (2026-01-01, …); DATE_TRUNC(ordered_on, WEEK(MONDAY)) | date | (…, 2026-01-01)"},
		{"text", `status IN ('paid', "open")`, "status | text | paid, open"},
		{"left out", "status != 'paid' AND status NOT IN ('open')", "status | text | not paid, open"},
		{"text with quotes and escapes", `status = 'it\'s' AND note_date = r'a\b'`, `status | text | it's; note_date | text | a\b`},
		{"text through a function", "LOWER(status) = 'paid'", "LOWER(status) | text | paid"},
		{"a function Glint doesn't know", "my_function(status) = 'paid'", "my_function(status) | text | paid"},
		{"numbers", "total BETWEEN -5 AND 9.99 AND id = +3 AND ratio > NUMERIC '1.5'", "total | number | [-5, 9.99]; id | number | [3, 3]; ratio | number | (1.5, …)"},
		{"hexadecimal isn't offered", "id = 0xFF", ""},
		{"a part of a date", "EXTRACT(YEAR FROM ordered_on) = 2026", "EXTRACT(YEAR FROM ordered_on) | number | [2026, 2026]"},
		{"a date from a timestamp", "EXTRACT(DATE FROM created_at) = '2026-01-01'", "EXTRACT(DATE FROM created_at) | date | [2026-01-01, 2026-01-01]"},
		{"true or false", "is_paid", "is_paid | boolean | true"},
		{"not", "NOT is_paid", "is_paid | boolean | false"},
		{"is not true", "is_paid IS NOT TRUE", "is_paid | boolean | false or empty"},
		{"is not false", "is_paid IS NOT FALSE", "is_paid | boolean | true or empty"},
		{"equals false", "is_paid = FALSE", "is_paid | boolean | false"},
		{"fields of a record, in any case", "o.Device.Category = 'mobile' AND `device`.category != 'tv'", "o.Device.Category | text | mobile; `device`.category | text | not tv"},
		{"when the table was split by date", "_PARTITIONTIME >= TIMESTAMP('2026-01-01')", "_PARTITIONTIME | date | [2026-01-01, …)"},
		{"parentheses and comments", "(ordered_on >= /* from */ '2026-01-01') -- é\n AND # é\n (status) = 'é'", "ordered_on | date | [2026-01-01, …); status | text | é"},
		{"what isn't offered", "status LIKE 'a%' AND NOT (id = 1) AND (id = 1 OR id = 2) AND id NOT BETWEEN 1 AND 2 AND id = total AND status IS NULL AND id IN UNNEST([1, 2]) AND 'a' IN UNNEST(tags) AND CASE WHEN id = 1 THEN TRUE END AND created_at > (SELECT MAX(created_at) FROM shop.orders)", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			sql := "SELECT 'é', COUNT(*) FROM shop.orders AS o WHERE " + tt.where + " GROUP BY 1 LIMIT 5"
			res := Find(BigQuery, sql, shop)
			if res.Unreadable != "" {
				t.Fatal(res.Unreadable)
			}
			var got []string
			for _, target := range res.Targets {
				parts := strings.Split(describeKind(target), " | ")
				got = append(got, strings.Join(parts[1:4], " | "))
				var texts []string
				for _, c := range target.Conditions {
					texts = append(texts, sql[c.Start:c.End])
				}
				if joined := strings.Join(texts, " AND "); joined != target.WrittenSQL || !strings.Contains(tt.where, texts[0]) {
					t.Errorf("conditions %q don't match %q", joined, target.WrittenSQL)
				}
			}
			if g := strings.Join(got, "; "); g != tt.want {
				t.Errorf("got\n\t%s\nwant\n\t%s", g, tt.want)
			}
		})
	}
}

func TestPlacesInGoogleSQL(t *testing.T) {
	sql := `WITH recent AS (
		SELECT * FROM shop.orders WHERE created_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 7 DAY)
	)
	SELECT o.id, (SELECT COUNT(*) FROM shop.orders x WHERE x.id = o.id AND x.ordered_on < '2026-06-01')
	FROM ` + "`my-project.shop.orders`" + ` o
	JOIN Recent r ON r.id = o.id AND r.created_at >= '2026-01-01'
	LEFT JOIN (SELECT * FROM shop.orders WHERE status = 'paid') big ON big.id = o.id, UNNEST(o.tags) tag
	WHERE o.ordered_on >= '2026-01-01' AND tag = 'gift'
	AND o.id IN (SELECT id FROM shop.orders WHERE total > 5)
	AND EXISTS (SELECT 1 FROM shop.orders WHERE is_paid)
	GROUP BY o.id HAVING MAX(o.ordered_on) >= '2026-03-01'
	UNION ALL
	(SELECT id, 0 FROM (SELECT * FROM my-project.shop.orders WHERE status = 'open'))`
	want := []string{
		"CTE recent | created_at",
		"part 1 of the UNION › subquery on line 4 | x.ordered_on",
		"part 1 of the UNION, joining r | r.created_at",
		"part 1 of the UNION › subquery big | status",
		"part 1 of the UNION | o.ordered_on",
		"part 1 of the UNION | tag",
		"part 1 of the UNION › subquery on line 9 | total",
		"part 1 of the UNION › subquery on line 10 | is_paid",
		"part 1 of the UNION, in HAVING | MAX(o.ordered_on)",
		"part 2 of the UNION › subquery in FROM on line 13 | status",
	}
	res := Find(BigQuery, sql, shop)
	var got []string
	keys := map[string]bool{}
	for _, target := range res.Targets {
		got = append(got, target.Place+" | "+target.Column)
		keys[target.Key] = true
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("%s\ngot\n\t%s", res.Unreadable, strings.Join(got, "\n\t"))
	}
	if len(keys) != len(want) {
		t.Errorf("%d targets have %d keys", len(want), len(keys))
	}
}

func TestSourcesInGoogleSQL(t *testing.T) {
	tests := map[string]string{
		"SELECT 1 FROM shop.orders WHERE status = 'a'":                                   "shop.orders.status",
		"SELECT 1 FROM shop.orders WHERE STATUS = 'a'":                                   "shop.orders.status",
		"SELECT 1 FROM `my-project`.shop.orders WHERE orders.status = 'a'":               "my-project.shop.orders.status",
		"SELECT 1 FROM shop.orders o WHERE o.device.category = 'a'":                      "shop.orders.device.category",
		"SELECT 1 FROM web.events_20261201 WHERE event_name = 'a'":                       "web.events_*.event_name",
		"SELECT 1 FROM `web.events_202612*` WHERE event_name = 'a'":                      "web.events_*.event_name",
		"SELECT 1 FROM other-project.shop.orders WHERE status = 'a'":                     "",
		"SELECT 1 FROM shop.orders WHERE LOWER(status) = 'a'":                            "",
		"SELECT 1 FROM shop.orders a JOIN shop.orders b ON TRUE WHERE status = 'a'":      "",
		"WITH orders AS (SELECT 'a' AS status) SELECT 1 FROM orders WHERE status = 'a'":  "",
		"SELECT 1 FROM shop.orders WHERE unknown = 'a'":                                  "",
		"SELECT 1 FROM (SELECT status FROM shop.orders) AS o WHERE o.status = 'a'":       "",
		"SELECT 1 FROM shop.orders o, UNNEST(o.tags) AS tag WITH OFFSET WHERE tag = 'a'": "",
	}
	for sql, want := range tests {
		res := Find(BigQuery, sql, shop)
		if len(res.Targets) != 1 {
			t.Errorf("%s: %d targets %s", sql, len(res.Targets), res.Unreadable)
			continue
		}
		got := ""
		if s := res.Targets[0].Source; s != nil {
			got = s.Table.Schema + "." + s.Table.Name + "." + s.Column
		}
		if got != want {
			t.Errorf("%s: got %q, want %q", sql, got, want)
		}
	}
}

func TestGoogleTargetsKeepTheirKeys(t *testing.T) {
	before := Find(BigQuery, "SELECT 1 FROM shop.orders o WHERE DATE_TRUNC(o.ordered_on, MONTH) >= '2026-01-01'", shop)
	after := Find(BigQuery, "-- moved\nSELECT 1 FROM shop.orders o WHERE is_paid AND date_trunc( O.`Ordered_On`,month ) < CURRENT_DATE()", shop)
	if len(before.Targets) != 1 || len(after.Targets) != 2 || before.Targets[0].Key != after.Targets[1].Key {
		t.Errorf("got %+v and %+v", before, after)
	}
	if name := after.Targets[1].ColumnName; name != "Ordered_On" {
		t.Errorf("the column's name is %q", name)
	}
}

func TestGoogleSQLThatCantBeFiltered(t *testing.T) {
	tests := map[string]string{
		"SELECT * FROM shop.orders WHERE":                "Glint couldn't read this SQL: Syntax error: Unexpected end of statement.",
		"SELECT * FROM shop.orders WHERE id = @id":       "This SQL already uses parameters such as @name or ?, so Glint can't add filters to it.",
		"SELECT * FROM shop.orders WHERE id = ?":         "This SQL already uses parameters such as @name or ?, so Glint can't add filters to it.",
		"FROM shop.orders |> WHERE id = 1":               "Filters aren't available for SQL that uses pipes (|>).",
		"SELECT * FROM shop.orders |> WHERE id = 1":      "Filters aren't available for SQL that uses pipes (|>).",
		"DELETE FROM shop.orders WHERE id = 1":           "Only SELECT queries can have filters.",
		"SELECT 1; SELECT 2":                             "Filters only work with a single statement.",
		"  -- nothing\n # here /* \n /* or \n here */ ;": "",
		"": "",
	}
	for sql, want := range tests {
		if res := Find(BigQuery, sql, nil); res.Unreadable != want || len(res.Targets) != 0 {
			t.Errorf("%q: got %q and %d targets, want %q", sql, res.Unreadable, len(res.Targets), want)
		}
	}
}

func TestApplyingToGoogleSQL(t *testing.T) {
	now := time.Date(2026, 12, 23, 1, 0, 0, 0, time.UTC)
	tokyo, err := time.LoadLocation("Asia/Tokyo")
	if err != nil {
		t.Fatal(err)
	}
	last30 := Value{Range: Range{Relative: &Relative{Kind: Last, Count: 30, Unit: Day}}}
	thisMonth := Value{Range: Range{Relative: &Relative{Kind: This, Unit: Month}}}
	number := func(from string) Value { return Value{Number: &NumberRange{From: &NumberBound{Value: from}}} }
	tests := []struct {
		name, from, where string
		value             Value
		// want is the WHERE, and then each parameter's type and value.
		want string
	}{
		{"a date", "shop.orders", "ordered_on >= '2026-01-01' AND is_paid AND ordered_on < '2026-02-01'", thisMonth,
			"(ordered_on >= @glint_1 AND ordered_on < @glint_2) AND is_paid AND TRUE; date 2026-12-01; date 2027-01-01"},
		{"a moment in a date column", "shop.orders", "ordered_on >= '2026-01-01'", last30, "(ordered_on >= @glint_1); date 2026-11-23"},
		{"a datetime, in the time zone", "shop.orders", "local_at >= '2026-01-01'", last30, "(local_at >= @glint_1); clock 2026-11-23 10:00:00"},
		{"a timestamp's month starts in the time zone", "shop.orders", "created_at >= '2026-01-01'", thisMonth,
			"(created_at >= @glint_1 AND created_at < @glint_2); moment 2026-12-01 00:00:00+09:00; moment 2027-01-01 00:00:00+09:00"},
		{"text", "shop.orders", "status = 'paid'", Value{Text: &TextValues{Values: []string{"a", "b"}}}, "(status IN UNNEST(@glint_1)); text [a b]"},
		{"not text", "shop.orders", "status = 'paid'", Value{Text: &TextValues{Values: []string{"a"}, Negated: true}}, "(status NOT IN UNNEST(@glint_1)); text [a]"},
		{"a whole number", "shop.orders", "id > 5", number("7"), "(id > @glint_1); int64 7"},
		{"a decimal", "shop.orders", "ratio > 5", number("7"), "(ratio > @glint_1); decimal 7"},
		{"a number of unknown type", "other.t", "n > 5", number("7.5"), "(n > @glint_1); decimal 7.5"},
		{"true or false", "shop.orders", "NOT is_paid", Value{Bool: &BoolValue{Value: true, OrEmpty: true}}, "((is_paid = @glint_1 OR is_paid IS NULL)); bool true"},
		{"any", "shop.orders", "is_paid", Value{Any: true}, "TRUE"},
		{"known from a timestamp", "other.t", "seen >= TIMESTAMP('2026-01-01')", last30, "(seen >= @glint_1); moment 2026-11-23 10:00:00+09:00"},
		{"a day is enough for a date or datetime", "other.t", "day >= CURRENT_DATE()", thisMonth, "(day >= @glint_1 AND day < @glint_2); date 2026-12-01; date 2027-01-01"},
		{"a moment isn't", "other.t", "day >= CURRENT_DATE()", last30, "(day >= @glint_1); ?"},
		{"nothing says", "other.t", "day >= '2026-01-01'", thisMonth, "(day >= @glint_1 AND day < @glint_2); ?; ?"},
	}
	names := map[source.Type]string{source.Date: "date", source.Clock: "clock", source.Moment: "moment", source.Text: "text", source.Int64: "int64", source.Decimal: "decimal", source.Bool: "bool"}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			start := "SELECT 1 FROM " + tt.from + " WHERE "
			sql := start + tt.where
			res := Find(BigQuery, sql, shop)
			if len(res.Targets) == 0 {
				t.Fatal("no targets: " + res.Unreadable)
			}
			tt.value.Targets = []string{res.Targets[0].Key}
			applied, err := Apply(BigQuery, sql, shop, []Value{tt.value}, now, tokyo)
			if err != nil {
				t.Fatal(err)
			}
			got := strings.TrimPrefix(applied.SQL, start)
			for _, p := range applied.Params {
				if p.Type == source.Unknown {
					got += "; ?"
					continue
				}
				v, err := p.Format(p.Type, tokyo)
				if err != nil {
					t.Fatal(err)
				}
				got += "; " + names[p.Type] + " " + v.Text
				if v.List != nil {
					got += fmt.Sprint(v.List)
				}
			}
			if got != tt.want {
				t.Errorf("got\n\t%s\nwant\n\t%s", got, tt.want)
			}
			if unsure := strings.Contains(tt.want, "?"); unsure != (len(applied.Unsure) == 1) {
				t.Errorf("got %+v", applied.Unsure)
			}
			for _, u := range applied.Unsure {
				if len(u.Tests) != 3 || !strings.HasSuffix(u.Tests[0].SQL, "WHERE (UNIX_DATE(day) IS NULL)") {
					t.Errorf("got %+v", u.Tests)
				}
			}
		})
	}
}

// The website wraps a query as "q" to count its values, and moves its filters
// along by adding "from:q" to their keys. See website/src/features/query/countInSql.ts.
func TestKeysInsideCounting(t *testing.T) {
	const sql = "WITH big AS (SELECT * FROM shop.orders WHERE total > 5) SELECT total FROM big WHERE status = 'paid'"
	const union = sql + " UNION ALL (SELECT total FROM shop.orders WHERE status = 'open')"
	for dialect, shop := range map[Dialect]Tables{Postgres: shop, BigQuery: shop, ClickHouse: nil} {
		for _, sql := range []string{sql, union} {
			keys := func(sql string) (keys []string) {
				res := Find(dialect, sql, shop)
				if res.Unreadable != "" {
					t.Fatal(res.Unreadable)
				}
				for _, target := range res.Targets {
					keys = append(keys, target.Key)
				}
				return keys
			}
			want := keys(sql)
			for i := range want {
				want[i] = strings.Replace(want[i], "main/", "main/from:q/", 1)
			}
			got := keys("SELECT total, count(*) AS count\nFROM (\n" + sql + "\n) AS q\nGROUP BY total\nORDER BY total")
			if len(want) < 2 || !slices.Equal(got, want) {
				t.Errorf("%s: got %q, want %q", dialect, got, want)
			}
		}
	}
}
