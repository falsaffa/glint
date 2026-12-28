package clickhousesql_test

import (
	_ "embed"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/falsaffa/glint/backend/internal/clickhousesql"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse/clickhousetest"
)

//go:embed testdata/analytics.sql
var analytics string

// conditions are those of every clause in sql, with their clause and operator.
func conditions(t *testing.T, sql string) []string {
	t.Helper()
	q, err := clickhousesql.Read(sql)
	if err != nil {
		return []string{err.Error()}
	}
	var out []string
	for _, statement := range q.Statements {
		for _, clause := range clickhousesql.Clauses(statement) {
			found := q.Conditions(clause)
			if found == nil {
				out = append(out, clause.Keyword+" unsure")
			}
			for _, c := range found {
				text := clause.Keyword + " " + sql[c.Start():c.End()]
				if _, operator, _, ok := c.Sides(); ok {
					text += " | " + operator
				}
				out = append(out, text)
			}
		}
	}
	return out
}

func TestConditions(t *testing.T) {
	for sql, want := range map[string][]string{
		"SELECT 1 FROM t WHERE a = 1 AND b >= 2 and c != 'x AND y'":         {"WHERE a = 1 | =", "WHERE b >= 2 | >=", "WHERE c != 'x AND y' | !="},
		"SELECT 1 FROM t WHERE ((a = 1) AND (b = 2)) AND (c)":               {"WHERE a = 1 | =", "WHERE b = 2 | =", "WHERE c"},
		"SELECT 1 FROM t WHERE a = 1 OR b = 2 AND c = 3":                    {"WHERE unsure"},
		"SELECT 1 FROM t WHERE (a = 1 OR b = 2) AND c = 3":                  {"WHERE (a = 1 OR b = 2)", "WHERE c = 3 | ="},
		"SELECT 1 FROM t WHERE a BETWEEN 1 AND 2 AND b NOT BETWEEN 3 AND 4": {"WHERE a BETWEEN 1 AND 2 | BETWEEN", "WHERE b NOT BETWEEN 3 AND 4 | NOT BETWEEN"},
		"SELECT 1 FROM t WHERE CASE WHEN a = 1 AND b THEN 1 END = 1 AND c":  {"WHERE CASE WHEN a = 1 AND b THEN 1 END = 1 | =", "WHERE c"},
		"SELECT 1 FROM t WHERE a = 1 AND b = 2 ? 1 : 0":                     {"WHERE unsure"},
		"SELECT 1 FROM t WHERE a NOT  IN (1) /* x */ -- y\n GROUP BY b":     {"WHERE a NOT  IN (1) | NOT IN"},
		"SELECT 1 FROM t PREWHERE a = 1 WHERE b = 2 HAVING c = 3 LIMIT 1":   {"PREWHERE a = 1 | =", "WHERE b = 2 | =", "HAVING c = 3 | ="},
		"SELECT 1 FROM a JOIN b ON a.x = b.x AND b.y = 1, c WHERE z = 1":    {"WHERE z = 1 | =", "ON a.x = b.x | =", "ON b.y = 1 | ="},
		"SELECT 1 FROM t WHERE a IS NOT TRUE AND b IS NULL":                 {"WHERE a IS NOT TRUE | IS NOT", "WHERE b IS NULL | IS"},
		"SELECT 1 FROM t WHERE a <=> 1 AND b IS DISTINCT FROM 2":            {"WHERE a <=> 1 | <=>", "WHERE b IS DISTINCT FROM 2 | IS"},
		"SELECT 1 FROM t WHERE a < 1 = 1 AND b = 1 = 1":                     {"WHERE a < 1 = 1", "WHERE b = 1 = 1"},
		"SELECT 1 FROM t WHERE and(a, b) AND c = 'é'":                       {"WHERE and(a, b)", "WHERE c = 'é' | ="},
		"SELECT 1 FROM t WHERE a IN (SELECT b FROM u WHERE c = 1)":          {"WHERE a IN (SELECT b FROM u WHERE c = 1) | IN", "WHERE c = 1 | ="},
		"SELECT (1":              {"something on line 1"},
		"SELECT 1\nFROM t WHERE": {"something on line 2"},
		"":                       nil,
		"-- nothing":             nil,
	} {
		if got := conditions(t, sql); !slices.Equal(got, want) {
			t.Errorf("%s\ngot\n\t%s\nwant\n\t%s", sql, strings.Join(got, "\n\t"), strings.Join(want, "\n\t"))
		}
	}
}

// Each condition that Glint finds is replaced by a name. ClickHouse then has to
// read the SQL as before, but for that one part. This is how the parser is
// compared with ClickHouse before taking a new version of it.
func TestConditionsAreWhereClickHouseSeesThem(t *testing.T) {
	queries := strings.Split(strings.TrimSpace(analytics), ";\n\n")
	db := clickhousetest.Newest(t)
	explain := func(sql string) []string { return strings.Split(db.Ask(t, "EXPLAIN AST "+sql), "\n") }
	var unread []string
	checked, unsure := 0, 0
	for _, sql := range queries {
		sql = strings.TrimSuffix(sql, ";")
		q, err := clickhousesql.Read(sql)
		if err != nil {
			unread = append(unread, sql)
			continue
		}
		for _, clause := range clickhousesql.Clauses(q.Statements[0]) {
			found := q.Conditions(clause)
			if found == nil {
				unsure++
			}
			for _, c := range found {
				before := explain(sql)
				after := explain(sql[:c.Start()] + "glint_marker" + sql[c.End():])
				if !onlyReplaced(before, after) {
					t.Errorf("%q isn't one condition of %s\nbefore\n%s\nafter\n%s", sql[c.Start():c.End()], sql, strings.Join(before, "\n"), strings.Join(after, "\n"))
				}
				checked++
			}
		}
	}
	// It reads all but the one with FROM first. It isn't sure about the four that mix AND with OR, a question mark, or an
	// arrow, which have nothing to filter.
	if len(unread) > 1 || checked < 180 || unsure > 4 {
		t.Errorf("checked %d conditions, was unsure about %d clauses, and couldn't read\n%s", checked, unsure, strings.Join(unread, "\n"))
	}
}

// onlyReplaced reports whether two trees, as indented lines, are the same but
// for one part, which is only the marker in the second.
func onlyReplaced(before, after []string) bool {
	at := slices.IndexFunc(after, func(line string) bool { return strings.TrimSpace(line) == "Identifier glint_marker" })
	if at < 0 || at >= len(before) || !slices.Equal(before[:at], after[:at]) {
		return false
	}
	indent := func(line string) int { return len(line) - len(strings.TrimLeft(line, " ")) }
	depth, end := indent(after[at]), at+1
	if indent(before[at]) != depth {
		return false
	}
	for end < len(before) && indent(before[end]) > depth {
		end++
	}
	return slices.Equal(before[end:], after[at+1:])
}

// SQL comes from people and AI apps, so none may keep the server busy or stop it.
func TestHostileSQL(t *testing.T) {
	r := strings.Repeat
	const n = 240
	for name, sql := range map[string]string{
		"parentheses":     "SELECT 1 WHERE " + r("(", n) + "a = 1" + r(")", n),
		"never closed":    "SELECT 1 WHERE " + r("(", n) + "a = 1",
		"too deep":        "SELECT 1 WHERE " + r("(", 60000) + "a = 1",
		"subqueries":      "SELECT 1 WHERE " + r("a IN (SELECT 1 WHERE ", n) + "a = 1" + r(")", n),
		"from":            r("SELECT 1 FROM (", n) + "SELECT 1" + r(")", n),
		"functions":       "SELECT " + r("f(", n) + "a" + r(")", n),
		"cases":           "SELECT " + r("CASE WHEN ", 10000) + "a" + r(" THEN 1 END", 10000),
		"nots":            "SELECT 1 WHERE " + r("NOT ", 32000) + "a",
		"minuses":         "SELECT 1 WHERE a = " + r("- ", 65000) + "1",
		"ands":            "SELECT 1 WHERE a = 1" + r(" AND a = 1", 13000),
		"arrows":          "SELECT f(" + r("x -> ", 26000) + "x)",
		"questions":       "SELECT " + r("a ? b : ", 16000) + "c",
		"intervals":       "SELECT " + r("interval + ", 11900) + "1",
		"unions":          r("SELECT 1 WHERE a = 1 UNION ALL ", 4200) + "SELECT 1",
		"joins":           "SELECT 1 FROM a" + r(" JOIN b ON a.x = 1", 7000),
		"side by side":    "SELECT 1 WHERE a = 1" + r(" AND a IN (SELECT 1 WHERE b = 1)", 4000),
		"names":           r("WITH a AS (", n) + "SELECT 1" + r(") SELECT 1", n),
		"dots":            "SELECT a" + r(".a", 60000),
		"casts":           "SELECT a" + r("::Date", 20000),
		"windows":         "SELECT " + r("sum(x) OVER (PARTITION BY ", n) + "1" + r(")", n),
		"less than":       "SELECT 1 WHERE a " + r("< ", 60000),
		"longer than any": r("SELECT 1; ", 1<<20),
	} {
		start := time.Now()
		if _, err := clickhousesql.Read(sql); err != nil && len(err.Error()) > 40 {
			t.Errorf("%s: %v", name, err)
		}
		// It takes 0.3 seconds at most, and minutes if a limit doesn't hold.
		if took := time.Since(start); took > 10*time.Second {
			t.Errorf("%s took %v", name, took)
		}
	}
}

func TestShortType(t *testing.T) {
	for typ, want := range map[string]string{
		"UInt64": "uint64", "Nullable(DateTime64(3, 'UTC'))": "datetime64", "LowCardinality(Nullable(String))": "string",
		"Array(Nullable(String))": "array", "Enum8('a(' = 1)": "enum8", "": "",
	} {
		if got := clickhousesql.ShortType(typ); got != want {
			t.Errorf("%s: got %q, want %q", typ, got, want)
		}
	}
}
