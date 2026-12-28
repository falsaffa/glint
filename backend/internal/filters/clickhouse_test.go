package filters

import (
	"fmt"
	"github.com/falsaffa/glint/backend/internal/clickhousesql"
	"strings"
	"testing"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
)

// clicks are the tables of a ClickHouse connection to the database events.
var clicks = func() Tables {
	columns := map[string]string{
		"id": "UInt64", "day": "Date", "far_day": "Nullable(Date32)", "at": "DateTime", "at_ms": "DateTime64(3, 'Asia/Tokyo')",
		"status": "LowCardinality(String)", "state": "Enum8('open' = 1, 'closed' = 2)", "code": "FixedString(3)", "ref": "UUID", "ip": "IPv4",
		"note_day": "String", "odd `name\\": "String", "total": "Decimal(12, 2)", "ratio": "Float64", "small_ratio": "Float32", "is_paid": "Bool", "flag": "UInt8", "tags": "Array(String)",
		"props": "JSON", "anything": "Dynamic", "attributes": "Map(String, String)", "n.key": "Array(String)", "place": "Tuple(country String, city String)",
	}
	return Tables{{"events", ""}: nil, {"events", "clicks"}: columns, {"shop", "orders"}: {"id": "UInt64", "at": "DateTime", "paid": "Bool"}}
}()

// clickHouseFinds are conditions on clicks. TestClickHouseGivesTheSameRows runs
// them too.
var clickHouseFinds = []struct {
	name  string
	where string
	want  string // as describeKind, without the place and SQL
}{
	{"since", "day >= '2026-01-01'", "day | date | [2026-01-01, …)"},
	{"two on one column", "day >= '2026-01-01' AND id > 0 AND day < '2026-02-01'", "day | date | [2026-01-01, 2026-02-01); id | number | (0, …)"},
	{"between, with typed dates", "day BETWEEN toDate('2026-01-01') AND makeDate(2026, 1, 31)", "day | date | [2026-01-01, 2026-01-31]"},
	{"the word DATE", "day >= DATE '2026-01-01' AND at < TIMESTAMP '2026-02-01 10:00:00'", "day | date | [2026-01-01, …); at | date | (…, 2026-02-01T10:00:00)"},
	{"a time", "at >= toDateTime('2026-01-01 09:00:00')", "at | date | [2026-01-01T09:00:00, …)"},
	{"a time with digits after the second", "at_ms >= toDateTime64('2026-01-01 09:00:00', 3)", "at_ms | date | [2026-01-01T09:00:00, …)"},
	{"a time in a time zone isn't in words", "at >= toDateTime('2026-01-01 09:00:00', 'Asia/Tokyo')", "at | date | ?"},
	{"the column on the right", "'2026-01-01' <= at", "at | date | [2026-01-01, …)"},
	{"casts", "at < CAST('2026-01-01' AS DateTime) AND day >= '2025-01-01'::Date AND far_day > CAST('2025-01-01', 'Date32')",
		"at | date | (…, 2026-01-01); day | date | [2025-01-01, …); far_day | date | (2025-01-01, …)"},
	{"last 30 days", "at >= now() - INTERVAL 30 DAY", "at | date | last 30 day"},
	{"last 30 days, as text", "at >= now() - INTERVAL '30 days'", "at | date | last 30 day"},
	{"last 30 days, as a function", "at >= now() - toIntervalDay(30)", "at | date | last 30 day"},
	{"last 30 days of a date", "day >= today() - 30", "day | date | last 30 day"},
	{"last 30 days, subtracted", "at >= subtractDays(now(), 30)", "at | date | last 30 day"},
	{"last 30 days, by unit", "at >= date_sub(DAY, 30, now())", "at | date | last 30 day"},
	{"last 3 months, by interval", "day >= date_sub(today(), INTERVAL 3 MONTH)", "day | date | last 3 month"},
	{"last 30 days, added", "at >= date_add(DAY, -30, now()) AND at_ms >= addDays(now64(3), -30)", "at | date | last 30 day; at_ms | date | last 30 day"},
	{"seconds aren't days", "at >= now() - 30", "at | date | ?"},
	{"last 48 hours aren't in words", "at >= now() - INTERVAL 48 HOUR", "at | date | ?"},
	{"midnight 30 days ago isn't quite 30 days", "at >= today() - 30", "at | date | ?"},
	{"today", "day >= today() AND CURRENT_DATE <= far_day AND at >= CURRENT_TIMESTAMP - INTERVAL 1 DAY", "day | date | this day; far_day | date | this day; at | date | last 1 day"},
	{"yesterday", "day >= yesterday()", "day | date | last 1 day"},
	{"this month", "at >= toStartOfMonth(now())", "at | date | this month"},
	{"this month, by name", "at >= date_trunc('month', now()) AND day >= dateTrunc('MONTH', today())", "at | date | this month; day | date | this month"},
	{"this month, as another type", "at >= toDateTime(toStartOfMonth(now()))", "at | date | this month"},
	{"this week", "day >= toMonday(now())", "day | date | this week"},
	{"this week, by its mode", "day >= toStartOfWeek(now(), 1)", "day | date | this week"},
	{"a week from Sunday isn't Glint's", "day >= toStartOfWeek(now())", "day | date | ?"},
	{"15 minutes aren't either", "at >= toStartOfFifteenMinutes(now())", "at | date | ?"},
	{"previous month", "at >= toStartOfMonth(now()) - INTERVAL 1 MONTH AND at < toStartOfMonth(now())", "at | date | previous month"},
	{"previous month, the other way around", "at >= toStartOfMonth(subtractMonths(now(), 1)) AND at < toStartOfMonth(now())", "at | date | previous month"},
	{"this quarter, with an end", "day >= toStartOfQuarter(today()) AND day < toStartOfQuarter(today()) + INTERVAL 1 QUARTER", "day | date | this quarter"},
	{"a date in a text column isn't a time", "note_day >= '2026-01-01'", ""},
	{"functions and casts on the column", "toDate(at) = '2026-01-01' AND CAST(at AS Date) > '2026-01-01' AND at::Date < '2026-01-01' AND toStartOfMonth(at) = '2026-01-01'",
		"toDate(at) | date | [2026-01-01, 2026-01-01]; CAST(at AS Date) | date | (2026-01-01, …); at::Date | date | (…, 2026-01-01); toStartOfMonth(at) | date | [2026-01-01, 2026-01-01]"},
	{"text", "status IN ('paid', 'open')", "status | text | paid, open"},
	{"one text in parentheses", "status IN ('paid')", "status | text | paid"},
	{"a list in brackets", "status IN ['paid', 'open']", "status | text | paid, open"},
	{"left out", "status != 'paid' AND status <> 'late' AND status NOT IN ('open')", "status | text | not paid, late, open"},
	{"text with quotes and escapes", `status = 'it\'s' AND note_day = 'a\\b' AND code = 'a''b'`, `status | text | it's; note_day | text | a\b; code | text | a'b`},
	{"the operator ==", "status == 'paid' AND id == 5", "status | text | paid; id | number | [5, 5]"},
	{"every kind of text", "state = 'open' AND code = 'US' AND ref = '61f0c404-5cb3-11e7-907b-a6006ad3dba0'",
		"state | text | open; code | text | US; ref | text | 61f0c404-5cb3-11e7-907b-a6006ad3dba0"},
	{"text through a function", "lower(status) = 'paid'", "lower(status) | text | paid"},
	{"a function Glint doesn't know", "myFunction(status) = 'paid'", "myFunction(status) | text | paid"},
	{"in a map, a tuple, and JSON", "attributes['plan'] = 'pro' AND place.country = 'KW' AND props.page = '/' AND props.page.:String = '/'",
		"attributes['plan'] | text | pro; place.country | text | KW; props.page | text | /; props.page.:String | text | /"},
	{"numbers", "total BETWEEN -5 AND 9.99 AND id = +3 AND ratio > 1.5", "total | number | [-5, 9.99]; id | number | [3, 3]; ratio | number | (1.5, …)"},
	{"hexadecimal isn't offered", "id = 0xFF", ""},
	{"a part of a date", "toYear(day) = 2026 AND EXTRACT(MONTH FROM day) = 3", "toYear(day) | number | [2026, 2026]; EXTRACT(MONTH FROM day) | number | [3, 3]"},
	{"true or false", "is_paid", "is_paid | boolean | true"},
	{"not", "NOT is_paid", "is_paid | boolean | false"},
	{"is not true", "is_paid IS NOT TRUE", "is_paid | boolean | false or empty"},
	{"equals false", "is_paid = false", "is_paid | boolean | false"},
	{"equals a number", "is_paid = 1", "is_paid | boolean | true"},
	{"a flag on its own", "flag AND NOT o.flag", "flag | boolean | true; o.flag | boolean | false"},
	{"a flag that's a number", "flag = 1", "flag | number | [1, 1]"},
	{"a number on its own isn't a flag", "id AND NOT id", ""},
	{"names in quotes, and with their table", "o.`status` = 'paid' AND \"state\" = 'open' AND clicks.code = 'US'", "o.`status` | text | paid; \"state\" | text | open; clicks.code | text | US"},
	{"parentheses and comments", "(day >= /* from */ '2026-01-01') -- é\n AND # é\n (status) = 'é'", "day | date | [2026-01-01, …); status | text | é"},
	{
		"what isn't offered", `status LIKE 'a%' AND NOT (id = 1) AND (id = 1 OR id = 2) AND id NOT BETWEEN 1 AND 2 AND id = flag AND status IS NULL AND equals(status, 'paid')
				AND has(tags, 'a') AND 'a' IN tags AND CASE WHEN id = 1 THEN 1 END AND at > (SELECT max(at) FROM clicks) AND id IN (SELECT 1) AND (id, status) IN ((1, 'a')) AND id = NULL`, "",
	},
}

func TestFindingInClickHouseSQL(t *testing.T) {
	for _, tt := range clickHouseFinds {
		t.Run(tt.name, func(t *testing.T) {
			sql := "SELECT 'é', count() FROM clicks AS o WHERE " + tt.where + " GROUP BY 1 LIMIT 5"
			res := Find(ClickHouse, sql, clicks)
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

func TestPlacesInClickHouseSQL(t *testing.T) {
	sql := `WITH recent AS (
		SELECT * FROM events.clicks WHERE at >= now() - INTERVAL 7 DAY
	), (SELECT max(id) FROM clicks WHERE flag = 1) AS newest
	SELECT o.id, (SELECT count() FROM clicks x WHERE x.id = o.id AND x.day < '2026-06-01')
	FROM events.clicks o
	ANY LEFT JOIN recent r ON r.id = o.id AND r.at >= '2026-01-01'
	LEFT JOIN (SELECT * FROM clicks WHERE status = 'paid') AS big ON big.id = o.id
	ARRAY JOIN o.tags AS tag
	PREWHERE o.day >= '2026-01-01'
	WHERE tag = 'gift'
	AND o.id IN (SELECT id FROM clicks WHERE total > 5)
	GROUP BY o.id HAVING max(o.day) >= '2026-03-01'
	UNION ALL
	(SELECT id, 0 FROM (SELECT * FROM clicks WHERE state = 'open'))`
	want := []string{
		"CTE recent | at",
		"subquery newest | flag",
		"part 1 of the UNION › subquery on line 4 | x.day",
		"part 1 of the UNION, joining r | r.at",
		"part 1 of the UNION › subquery big | status",
		"part 1 of the UNION, in PREWHERE | o.day",
		"part 1 of the UNION | tag",
		"part 1 of the UNION › subquery on line 11 | total",
		"part 1 of the UNION, in HAVING | max(o.day)",
		"part 2 of the UNION › subquery in FROM on line 14 | state",
	}
	res := Find(ClickHouse, sql, clicks)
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

func TestSourcesInClickHouseSQL(t *testing.T) {
	tests := map[string]string{
		"SELECT 1 FROM clicks WHERE status = 'a'":                                       "events.clicks.status",
		"SELECT 1 FROM events.clicks WHERE clicks.status = 'a'":                         "events.clicks.status",
		"SELECT 1 FROM events.clicks WHERE events.clicks.status = 'a'":                  "events.clicks.status",
		"SELECT 1 FROM clicks FINAL WHERE status = 'a'":                                 "events.clicks.status",
		"SELECT 1 FROM clicks AS c FINAL SAMPLE 0.1 WHERE c.status = 'a'":               "events.clicks.status",
		"SELECT 1 FROM clicks c, shop.orders o WHERE status = 'a'":                      "events.clicks.status",
		"SELECT status AS status FROM clicks WHERE status = 'a'":                        "events.clicks.status",
		"SELECT c.status AS status FROM clicks c WHERE status = 'a'":                    "events.clicks.status",
		"SELECT 1 FROM `clicks` WHERE `odd ``name\\\\` = 'a'":                           "events.clicks.odd `name\\",
		"SELECT 1 FROM orders WHERE status = 'a'":                                       "",
		"SELECT 1 FROM clicks WHERE STATUS = 'a'":                                       "", // ClickHouse's names depend on case.
		"SELECT 1 FROM clicks WHERE lower(status) = 'a'":                                "",
		"SELECT 1 FROM clicks a JOIN clicks b ON a.id = b.id WHERE status = 'a'":        "",
		"WITH clicks AS (SELECT 'a' AS status) SELECT 1 FROM clicks WHERE status = 'a'": "",
		"SELECT 1 FROM (SELECT status FROM clicks) AS c WHERE c.status = 'a'":           "",
		"SELECT lower(status) AS status FROM clicks WHERE status = 'a'":                 "",
		"SELECT note_day AS status FROM clicks WHERE status = 'a'":                      "",
		"WITH upper(note_day) AS status SELECT 1 FROM clicks WHERE status = 'a'":        "",
		"SELECT 1 FROM clicks ARRAY JOIN tags AS status WHERE status = 'a'":             "",
		"SELECT 1 FROM clicks ARRAY JOIN splitByChar(',', note_day) AS b WHERE b = 'a'": "",
	}
	for sql, want := range tests {
		res := Find(ClickHouse, sql, clicks)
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

// ClickHouse reads a name as what SELECT or WITH gave it to, before it looks for
// a column.
func TestNamesThatHideColumnsInClickHouse(t *testing.T) {
	tests := map[string]string{
		"SELECT toStartOfMonth(at) AS at FROM clicks WHERE at >= '2026-01-01'":                    "date unsure",
		"SELECT toString(day) AS day FROM clicks WHERE day = '2026-01-01'":                        "text",
		"WITH toYear(day) AS day SELECT 1 FROM clicks WHERE day = 2026":                           "number",
		"SELECT count() AS id FROM clicks HAVING id > 5":                                          "number",
		"SELECT max(at) AS latest FROM clicks HAVING latest > '2026-01-01'":                       "date unsure",
		"SELECT day AS d, d AS e FROM clicks WHERE e >= '2026-01-01'":                             "date unsure",
		"SELECT c.day AS day FROM clicks c WHERE day >= '2026-01-01'":                             "date",
		"SELECT 1 FROM (SELECT day FROM clicks) WHERE day >= '2026-01-01'":                        "date unsure",
		"WITH '2026-01-01' AS start SELECT 1 FROM clicks WHERE start = '2026-01-01'":              "",
		"SELECT 1 FROM clicks c, (SELECT 1 AS day) x WHERE day >= '2026-01-01'":                   "date unsure",
		"SELECT 1 FROM clicks c, (SELECT 1 AS day) x WHERE c.day >= '2026-01-01'":                 "date",
		"SELECT a AS b, b AS a FROM clicks WHERE a >= '2026-01-01'":                               "date unsure",
		"WITH toString(day) AS day SELECT 1 FROM (SELECT * FROM clicks WHERE day = '2026-01-01')": "text",
	}
	for sql, want := range tests {
		res := Find(ClickHouse, sql, clicks)
		var got []string
		for _, target := range res.Targets {
			text := string(target.Kind)
			if target.Kind == Date && !target.sure {
				text += " unsure"
			}
			got = append(got, text)
		}
		if g := strings.Join(got, "; "); g != want {
			t.Errorf("%s\n\tgot %q, want %q %s", sql, g, want, res.Unreadable)
		}
	}
}

func TestClickHouseTargetsKeepTheirKeys(t *testing.T) {
	before := Find(ClickHouse, "SELECT 1 FROM clicks c WHERE toStartOfMonth(c.day) >= '2026-01-01'", clicks)
	after := Find(ClickHouse, "-- moved\nSELECT 1 FROM clicks c WHERE is_paid AND toStartOfMonth( c.`day` ) < today()", clicks)
	if len(before.Targets) != 1 || len(after.Targets) != 2 || before.Targets[0].Key != after.Targets[1].Key {
		t.Errorf("got %+v and %+v", before, after)
	}
	// It's also the name of a unit, as in date_sub(DAY, 1, day).
	for _, sql := range []string{"toStartOfMonth( c.`day` ) < today()", "toStartOfMonth(day) < today()", "date_sub(DAY, 1, day) < today()", "day < today()"} {
		if name := Find(ClickHouse, "SELECT 1 FROM clicks c WHERE "+sql, clicks).Targets[0].ColumnName; name != "day" {
			t.Errorf("%s: the column's name is %q", sql, name)
		}
	}
}

func TestClickHouseSQLThatCantBeFiltered(t *testing.T) {
	const params = "This SQL already uses parameters such as {name:String}, so Glint can't add filters to it."
	tests := map[string]string{
		"SELECT * FROM clicks WHERE":                         "Glint couldn't read this SQL to look for filters: something on line 1.",
		"SELECT * FROM clicks WHERE id = {id:UInt64}":        params,
		"FROM clicks SELECT * WHERE id = 1":                  "Glint couldn't read this SQL to look for filters: something on line 1.",
		"SHOW TABLES":                                        "Only SELECT queries can have filters.",
		"DROP TABLE clicks":                                  "Only SELECT queries can have filters.",
		"SELECT 1; SELECT 2":                                 "Filters only work with a single statement.",
		"SELECT 1 WHERE 1 = 1 " + strings.Repeat(" ", 1<<17): "Glint couldn't read this SQL to look for filters: it's too long.",
		"  -- nothing\n # here \n /* or \n here */ ;":        "",
		"": "",
	}
	for sql, want := range tests {
		if res := Find(ClickHouse, sql, nil); res.Unreadable != want || len(res.Targets) != 0 {
			t.Errorf("%.60q: got %q and %d targets, want %q", sql, res.Unreadable, len(res.Targets), want)
		}
	}
}

// However the SQL is written, finding its filters and time grains takes no time.
func TestFindingInHostileClickHouseSQL(t *testing.T) {
	chain := func(link string) string {
		var out strings.Builder
		for i := range 300 {
			fmt.Fprintf(&out, ", "+link+" AS a%[2]d", fmt.Sprintf("a%d", i), i+1)
		}
		return out.String()
	}
	for name, sql := range map[string]string{
		"names of names":        "SELECT toStartOfMonth(at) AS a0" + chain("%[1]s + %[1]s + %[1]s + %[1]s") + " FROM clicks WHERE a300 = 1 AND a20 > 2",
		"names in functions":    "SELECT toStartOfMonth(at) AS a0" + chain("max(%[1]s, %[1]s, %[1]s)") + ", toStartOfMonth(a9) AS z FROM clicks WHERE a300 = 1 AND max(a20) > 2",
		"names of one function": "SELECT at AS a0" + chain("max(%[1]s)") + ", toStartOfMonth(a300) AS z FROM clicks WHERE a300 = 1 AND max(a300) > 2",
		"each the other":        "SELECT a AS b, b AS a, toStartOfMonth(a) FROM clicks WHERE a > '2026-01-01' AND b = 1",
		"itself":                "SELECT max(a) AS a, toStartOfMonth(a) AS a FROM clicks WHERE a > '2026-01-01'",
		"many grains":           "SELECT 1" + strings.Repeat(", toStartOfMonth(at)", 5000) + " FROM clicks",
		"many filters":          "SELECT 1 FROM clicks WHERE id > 1" + strings.Repeat(" AND id > 1", 10000),
		"many subqueries":       "SELECT 1 FROM clicks" + strings.Repeat(" JOIN (SELECT toStartOfMonth(at) AS m FROM clicks WHERE id = 1) x ON x.m = '2026-01-01'", 1000),
	} {
		start := time.Now()
		res := Find(ClickHouse, sql, clicks)
		// Each takes under 0.1 seconds, and more than anyone waits if it forgets what
		// it has followed.
		if took := time.Since(start); took > 10*time.Second || res.Unreadable != "" {
			t.Errorf("%s took %v %s", name, took, res.Unreadable)
		}
		start = time.Now()
		Read(ClickHouse, sql, clicks)
		if took := time.Since(start); took > 10*time.Second {
			t.Errorf("reading %s took %v", name, took)
		}
	}
}

func TestApplyingToClickHouseSQL(t *testing.T) {
	now := time.Date(2026, 12, 23, 1, 0, 0, 0, time.UTC)
	tokyo, err := time.LoadLocation("Asia/Tokyo")
	if err != nil {
		t.Fatal(err)
	}
	last30 := Value{Range: Range{Relative: &Relative{Kind: Last, Count: 30, Unit: Day}}}
	thisMonth := Value{Range: Range{Relative: &Relative{Kind: This, Unit: Month}}}
	number := func(from string) Value { return Value{Number: &NumberRange{From: &NumberBound{Value: from}}} }
	text := func(values ...string) Value { return Value{Text: &TextValues{Values: values}} }
	yes := Value{Bool: &BoolValue{Value: true}}
	tests := []struct {
		name, from, where string
		value             Value
		// want is the WHERE, and then each parameter's type and value.
		want string
	}{
		{"a date", "clicks", "day >= '2026-01-01' AND is_paid AND day < '2026-02-01'", thisMonth,
			"(day >= {glint_1} AND day < {glint_2}) AND is_paid AND TRUE; date 2026-12-01; date 2027-01-01"},
		{"a moment in a date column", "clicks", "day >= '2026-01-01'", last30, "(day >= {glint_1}); date 2026-11-23"},
		{"a time's month starts in the time zone", "clicks", "at_ms >= '2026-01-01'", thisMonth,
			"(at_ms >= {glint_1} AND at_ms < {glint_2}); moment 2026-12-01 00:00:00+09:00; moment 2027-01-01 00:00:00+09:00"},
		{"text", "clicks", "status = 'paid'", text("a", "b"), "(status IN {glint_1}); text [a b]"},
		{"not text", "clicks", "status = 'paid'", Value{Text: &TextValues{Values: []string{"a"}, Negated: true}}, "(status NOT IN {glint_1}); text [a]"},
		{"text inside JSON", "clicks", "props.page = '/'", text("a"), "(toString(props.page) IN {glint_1}); text [a]"},
		{"a whole number", "clicks", "id > 5", number("7"), "(id > {glint_1}); number 7"},
		{"a small float", "clicks", "small_ratio > 5", number("7.1"), "(small_ratio > {glint_1}); float32 7.1"},
		{"a decimal", "clicks", "total > 5", number("7.10"), "(total > {glint_1}); decimal 7.10"},
		{"true or false", "clicks", "is_paid", yes, "(is_paid = {glint_1}); bool true"},
		{"a flag", "clicks", "flag", yes, "(toBool(flag) = {glint_1}); bool true"},
		{"a flag of unknown type", "other", "active = true", yes, "(toBool(active) = {glint_1}); bool true"},
		{"any", "clicks", "is_paid", Value{Any: true}, "TRUE"},
		{"nothing says", "other", "d >= '2026-01-01'", thisMonth, "(d >= {glint_1} AND d < {glint_2}); ?; ?"},
		// What a time is compared with says nothing about the column.
		{"a typed date doesn't either", "other", "d >= toDate('2026-01-01')", last30, "(d >= {glint_1}); ?"},
	}
	names := map[source.Type]string{source.Date: "date", source.Moment: "moment", source.Text: "text", source.Number: "number",
		source.Float32: "float32", source.Float64: "float64", source.Decimal: "decimal", source.Bool: "bool"}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			start := "SELECT 1 FROM " + tt.from + " WHERE "
			sql := start + tt.where
			res := Find(ClickHouse, sql, clicks)
			if len(res.Targets) == 0 {
				t.Fatal("no targets: " + res.Unreadable)
			}
			tt.value.Targets = []string{res.Targets[0].Key}
			applied, err := Apply(ClickHouse, sql, clicks, []Value{tt.value}, now, tokyo)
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
				if len(u.Tests) != 0 || !strings.HasSuffix(u.Ask, "WHERE (lower([d]) = '')") {
					t.Errorf("got %+v", u)
				}
				if err := u.Not("UInt64"); err.Error() != "A filter can't be used, because d holds UInt64 in the main query, which isn't a date or time." {
					t.Error(err)
				}
			}
		})
	}
}

// Whatever the SQL is, Glint reads it without failing, and changes only the
// conditions it found.
func FuzzClickHouseSQL(f *testing.F) {
	for _, tt := range clickHouseFinds {
		f.Add("SELECT 1 FROM clicks AS o WHERE " + tt.where)
	}
	for _, tt := range clickHouseGrainsFound {
		f.Add(tt.sql)
	}
	f.Add("WITH a AS (SELECT day AS x FROM clicks), 1 AS y SELECT x AS z FROM a LEFT JOIN b ON a.x = b.x AND b.y = 1, c ARRAY JOIN d AS e PREWHERE x > '2026-01-01' HAVING max(z) > 1 UNION ALL (SELECT 1)")
	f.Add("status = 'a' AND id IN (SELECT id FROM clicks) -- (")
	f.Fuzz(func(t *testing.T, sql string) {
		Read(ClickHouse, sql, clicks)
		if _, err := ReadCondition(ClickHouse, Table{"shop", "clicks"}, sql, clicks); err == nil {
			// The parentheses around it still close after all of it.
			around := clickhousesql.Tokens(ConditionSQL(sql))
			if len(clickhousesql.Unwrapped(around)) > len(around)-2 {
				t.Fatalf("%q leaves its parentheses", sql)
			}
		}
		for _, target := range Find(ClickHouse, sql, clicks).Targets {
			if target.Kind == Grain {
				if _, err := Apply(ClickHouse, sql, clicks, []Value{{Targets: []string{target.Key}, Grain: Year}}, time.Now(), time.UTC); err != nil {
					t.Fatalf("%q by year: %v", sql, err)
				}
				continue
			}
			applied, err := Apply(ClickHouse, sql, clicks, []Value{{Targets: []string{target.Key}, Range: Range{AllTime: target.Kind == Date}, Any: target.Kind != Date}}, time.Now(), time.UTC)
			if err != nil {
				// Such as a = ''AND b, where TRUE would touch the AND. It says so.
				return
			}
			want, at := "", 0
			for _, c := range target.Conditions {
				want, at = want+sql[at:c.Start]+"TRUE", c.End
			}
			if want += sql[at:]; applied.SQL != want {
				t.Fatalf("%q became %q, not %q", sql, applied.SQL, want)
			}
		}
	})
}
