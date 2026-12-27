package clickhousesql

import (
	"strings"
	"testing"
)

func TestTokens(t *testing.T) {
	for sql, want := range map[string]string{
		"SELECT 1":                    "SELECT|1",
		"SELECT 4 // 2\n+1":           "SELECT|4|+|1",
		"SELECT 1 # x\n+1 #! y":       "SELECT|1|+|1",
		"SELECT 1 #x":                 "SELECT|1|#|x",
		"a--b\nc":                     "a|c",
		"/* a /* b */ c":              "c",
		"a /* never closed":           "a",
		"SELECT 'it''s', 'a\\'b'":     "SELECT|'it''s'|,|'a\\'b'",
		"`a``b` \"c\"\"d\" `e\\`f`":   "`a``b`|\"c\"\"d\"|`e\\`f`",
		"'never closed":               "'never closed",
		"'a\\":                        "'a\\",
		"SELECT ‘a 'b’ AS “c d”":      "SELECT|‘a 'b’|AS|“c d”",
		"$$a 'b$$ $x$ $$ $x$ $1 a$b":  "$$a 'b$$|$x$ $$ $x$|$|1|a$b",
		"a\u00a0b\u200bc\ufeff":       "a|b|c",
		"a.b>=-1.5":                   "a|.|b|>|=|-|1|.|5",
		"SELECT é":                    "SELECT|é",
		"":                            "",
		"\xff":                        "\xff",
		"SELECT '-- not a comment' x": "SELECT|'-- not a comment'|x",
	} {
		var got []string
		for _, token := range Tokens(sql) {
			got = append(got, token.Text)
			if sql[token.Start:token.End] != token.Text {
				t.Errorf("%q: %q isn't at %d", sql, token.Text, token.Start)
			}
		}
		if text := strings.Join(got, "|"); text != want {
			t.Errorf("%q: got %q, want %q", sql, text, want)
		}
	}
}

func TestValues(t *testing.T) {
	for text, want := range map[string]string{
		`'it''s'`:             "it's",
		`'a\'b\\c\n\x41\d\e'`: "a'b\\c\nA\\d\x1b",
		"`a``b`":              "a`b",
		`"c""d\"e"`:           `c"d"e`,
		"‘a'b’":               "a'b",
		"“c d”":               "c d",
		"$x$a'b$x$":           "a'b",
		"$$$$":                "",
		"''":                  "",
		"word":                "word",
	} {
		if got := Tokens(text)[0].Value(); got != want {
			t.Errorf("%s: got %q, want %q", text, got, want)
		}
	}
}

func TestReads(t *testing.T) {
	for sql, want := range map[string]bool{
		"SELECT 1":                            true,
		"-- hello\n /* there */ ((select 1))": true,
		"WITH 1 AS x SELECT x":                true,
		"FROM t SELECT 1":                     true,
		"SHOW TABLES":                         true,
		"DESCRIBE t":                          true,
		"desc t":                              true,
		"EXISTS t":                            true,
		"EXPLAIN SELECT 1":                    true,
		"SELECT 'INSERT INTO'":                true,
		"SELECT insert FROM t":                true,
		"KILL QUERY WHERE 1":                  false,
		"/* SELECT */ KILL QUERY WHERE 1":     false,
		"-- SELECT\nKILL QUERY WHERE 1":       false,
		"// SELECT\nKILL QUERY WHERE 1":       false,
		"# SELECT\nKILL QUERY WHERE 1":        false,
		"INSERT INTO t VALUES (1)":            false,
		"WITH 1 AS x INSERT INTO t SELECT x":  false,
		"with x as (select 1) insert\ninto t": false,
		"SYSTEM RELOAD CONFIG":                false,
		"SET x = 1":                           false,
		"'SELECT'":                            false,
		"`SELECT` 1":                          false,
		"−SELECT 1":                           false,
		"((":                                  false,
		"":                                    false,
	} {
		if got := Reads(Tokens(sql)); got != want {
			t.Errorf("%q: got %v", sql, got)
		}
	}
	for sql, want := range map[string]bool{
		"DESCRIBE url('http://a', 'CSV')": true,
		"desc table url ('http://a')":     true,
		"DESCRIBE TABLE `url`('x')":       true,
		"DESCRIBE shop.orders":            false,
		"DESCRIBE TABLE orders":           false,
		"DESCRIBE (SELECT count(1))":      false,
		"DESCRIBE TABLE (SELECT 1)":       false,
		"SELECT url('x')":                 false,
		"DESCRIBE":                        false,
	} {
		if got := DescribesFunction(Tokens(sql)); got != want {
			t.Errorf("%q: got %v", sql, got)
		}
	}
}

func TestSettings(t *testing.T) {
	for sql, want := range map[string][2]string{
		"SELECT 1 SETTINGS a = 1, `b`='x, y', c = DEFAULT;":              {"a=1 b=x, y c", ""},
		"SELECT 1 settings a=0x10, b=1_0, c=1e3, d=4.0, e=010, f=0":      {"a=16 b=10 c=1000 d=4 e=10 f=0", ""},
		"SELECT 1 SETTINGS a = -0.5, b = true, c = -3":                   {"a=-0.5 b=true c=-3", ""},
		"SELECT 1 SETTINGS a = {'t': 'x = 1, y'}, b = 2 FORMAT CSV":      {"a={'t':'x = 1, y'} b=2", ""},
		"SELECT 1 SETTINGS a = 1 SETTINGS b = 2":                         {"a=1 b=2", ""},
		"SELECT 1 SETTINGS a = ['x', 'y'], b = 1":                        {"a=['x','y'] b=1", ""},
		"(SELECT 1) SETTINGS a = 1 -- done":                              {"a=1", ""},
		"SELECT * FROM (SELECT 1 SETTINGS a = 1) SETTINGS b = 2":         {"b=2", "a=1"},
		"SELECT * FROM (SELECT 1 SETTINGS a = 1, b = 2) WHERE 1":         {"", "a=1 b=2"},
		"SELECT 1 SETTINGS a = 1 UNION ALL SELECT 2 SETTINGS b = 2":      {"b=2", "a=1"},
		"WITH x AS (SELECT 1 SETTINGS a = 1) SELECT * FROM x":            {"", "a=1"},
		"SELECT settings FROM settings WHERE settings = 1 AND a = 1":     {"", ""},
		"SELECT 'SETTINGS a = 1' /* SETTINGS b = 1 */":                   {"", ""},
		"SELECT * FROM settings final":                                   {"", ""},
		"SELECT 1 SETTINGS a =":                                          {"", ""},
		"SELECT 1 SETTINGS a = 1,":                                       {"a=1", ""},
		"SELECT 1 SETTINGS a = 1 b = 2":                                  {"", "a=1"},
		"SELECT 1 SETTINGS a = {x:UInt8}":                                {"a={x:UInt8}", ""},
		"CREATE TABLE t (a Int8) ENGINE = Memory SETTINGS a = 1 AS x":    {"", "a=1"},
		"SELECT 1 SETTINGS a = 'it''s', b = 18446744073709551616":        {"a=it's b=18446744073709551616", ""},
		"SELECT 1 SETTINGS a = 1; SELECT 2":                              {"a=1", ""},
		"SELECT 1 SETTINGS a = (1":                                       {"a=(1", ""},
		"SELECT (SELECT 1 SETTINGS a = 1), (SELECT 1 SETTINGS b = (2) )": {"", "a=1 b=(2)"},
	} {
		end, nested := Settings(Tokens(sql))
		if got := [2]string{words(end), words(nested)}; got != want {
			t.Errorf("%q: got %q, want %q", sql, got, want)
		}
	}
	end, _ := Settings(Tokens("SELECT 'é' SETTINGS a = 1"))
	if end[0].At != 12 {
		t.Errorf("got %d", end[0].At)
	}
}

func words(settings []Setting) string {
	out := make([]string, len(settings))
	for i, s := range settings {
		out[i] = s.Name
		if s.Value != nil {
			out[i] += "=" + *s.Value
		}
	}
	return strings.Join(out, " ")
}

func FuzzReading(f *testing.F) {
	f.Add("SELECT 1 SETTINGS a = {'t': 1}, b = -0.5; $x$ ‘ “ ' \" ` /* -- #")
	f.Fuzz(func(t *testing.T, sql string) {
		tokens := Tokens(sql)
		at := 0
		for _, token := range tokens {
			if token.Start < at || token.End <= token.Start {
				t.Fatalf("%q: a token at %d to %d", sql, token.Start, token.End)
			}
			at = token.End
			token.Value()
		}
		Reads(tokens)
		DescribesFunction(tokens)
		Settings(tokens)
	})
}
