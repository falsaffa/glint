package clickhouse

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse/clickhousetest"
)

var usual = source.Limits{Duration: 20 * time.Second, Rows: 1000, Bytes: 1 << 20}

// anyone is a config for an account that may do anything, for what must be
// refused all the same.
func anyone(db *clickhousetest.Database) Config { return configFor(db, clickhousetest.Username) }

// written has a result's columns on the first line, then its rows.
func written(result *source.Result) string {
	if result == nil {
		return "nothing"
	}
	var out strings.Builder
	for i, c := range result.Columns {
		if i > 0 {
			out.WriteString(" | ")
		}
		out.WriteString(c.Name + " " + c.Type)
	}
	line := func(start string, row []*string) {
		out.WriteString("\n" + start)
		for i, text := range row {
			if i > 0 {
				out.WriteString(" | ")
			}
			if text == nil {
				out.WriteString("NULL")
			} else {
				out.WriteString(*text)
			}
		}
	}
	for _, row := range result.Rows {
		line("", row)
	}
	if result.Totals != nil {
		line("totals: ", result.Totals)
	}
	if result.Truncated {
		out.WriteString("\ntruncated")
	}
	return out.String()
}

func TestValues(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		reader := configFor(db, db.User(t, "", "SELECT ON "+db.Name+".*"))
		for sql, want := range map[string]string{
			"SELECT toUInt64(18446744073709551615) a, CAST(NULL, 'Nullable(String)') b, 9007199254740993 c": "a uint64 | b string | c uint64\n18446744073709551615 | NULL | 9007199254740993",
			"SELECT toUInt256('115792089237316195423570985008687907853269984665640564039457584007913129639935') a": "a uint256\n" +
				"115792089237316195423570985008687907853269984665640564039457584007913129639935",
			"SELECT toDecimal128('12345678901234567890.120', 3) a, toDecimal256('1.5', 60) b":            "a decimal | b decimal\n12345678901234567890.12 | 1.5",
			"SELECT toDateTime64('2026-01-02 03:04:05.123456789', 9, 'Asia/Riyadh') a, toDate(a) b":      "a datetime64 | b date\n2026-01-02 03:04:05.123456789 | 2026-01-02",
			"SELECT toDateTime('2026-01-02 03:04:05', 'UTC') a, toDate32('1900-01-01') b":                "a datetime | b date32\n2026-01-02 03:04:05 | 1900-01-01",
			"SELECT [toUInt64(18446744073709551615), 2] a, map('k', 1) b, (1, 'a/b') c, [] d":            "a array | b map | c tuple | d array\n[18446744073709551615,2] | {\"k\":1} | [1,\"a/b\"] | []",
			"SELECT CAST((1, 'x'), 'Tuple(n UInt8, s String)') a, ['say \"hi\"'] b":                      "a tuple | b array\n{\"n\":1,\"s\":\"x\"} | [\"say \\\"hi\\\"\"]",
			"SELECT 0 / 0 a, 1 / 0 b, -1 / 0 c, toFloat32(0.1) d, 1e-9 e, true f":                        "a float64 | b float64 | c float64 | d float32 | e float64 | f bool\nnan | inf | -inf | 0.1 | 1e-9 | true",
			"SELECT concat('a', unhex('ff'), 'b') a, 'null' b, '' c, '1\\n\\t\"é\\'' d":                  "a string | b string | c string | d string\na�b | null |  | 1\n\t\"é'",
			"SELECT toLowCardinality(toNullable('x')) a, CAST('a', 'Enum8(\\'a\\' = 1, \\'(\\' = 2)') b": "a string | b enum8\nx | a",
			"SELECT toUUID('61f0c404-5cb3-11e7-907b-a6006ad3dba0') a, toIPv4('1.2.3.4') b, NULL c":       "a uuid | b ipv4 | c nothing\n61f0c404-5cb3-11e7-907b-a6006ad3dba0 | 1.2.3.4 | NULL",
			"SELECT CAST(1.5, 'SimpleAggregateFunction(sum, Decimal(38, 2))') a":                         "a decimal\n1.5",
			"SELECT 1 AS a, 1 AS a":          "a uint8 | a uint8\n1 | 1",
			"SELECT 1 a WHERE 0":             "a uint8",
			"SELECT 'x' AS `odd \"name\\``;": "odd \"name` string\nx",
			"/* hi */ (SELECT 1 a) -- bye":   "a uint8\n1",
			"WITH 1 AS a SELECT a":           "a uint8\n1",
			"FROM numbers(2) SELECT number":  "number uint64\n0\n1",
		} {
			result, err := reader.Query(t.Context(), sql, nil, usual)
			if got := written(result); err != nil || got != want {
				t.Errorf("%s: got %s, %v, want %s", sql, got, err, want)
			}
		}
		db.Exec(t, "CREATE TABLE orders (id UInt64) ENGINE = Memory")
		for sql, want := range map[string]string{
			"SHOW TABLES":                                "name string\norders",
			"EXISTS orders":                              "result uint8\n1",
			"EXPLAIN SELECT 1":                           "explain string\n",
			"DESCRIBE TABLE orders":                      "name string | type string",
			"DESCRIBE (SELECT 1 a)":                      "name string | type string",
			"SHOW CREATE orders":                         "statement string\nCREATE TABLE",
			"SELECT * FROM orders":                       "id uint64",
			"SELECT count() FROM " + db.Name + ".orders": "count() uint64\n0",
		} {
			if result, err := reader.Query(t.Context(), sql, nil, usual); err != nil || !strings.HasPrefix(written(result), want) {
				t.Errorf("%s: got %s, %v", sql, written(result), err)
			}
		}
	})
}

func TestOnlyReads(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		db.Exec(t, "CREATE TABLE orders (id UInt64) ENGINE = MergeTree ORDER BY id", "INSERT INTO orders VALUES (1)")
		// It would be read from another port of the same server.
		address := "'http://127.0.0.1:8123/?query=SELECT+1', 'CSV', 'a String'"
		for sql, want := range map[string]*source.QueryError{
			"INSERT INTO orders VALUES (2)":                                errReadOnly,
			"WITH 2 AS x INSERT INTO orders SELECT x":                      errReadOnly,
			"INSERT INTO FUNCTION file('x.csv', 'CSV', 'a Int8') SELECT 1": errReadOnly,
			"CREATE TABLE more (id UInt8) ENGINE = Memory":                 errReadOnly,
			"CREATE TEMPORARY TABLE more (id UInt8)":                       errReadOnly,
			"DROP TABLE orders":                                            errReadOnly,
			"ALTER TABLE orders DELETE WHERE 1":                            errReadOnly,
			"TRUNCATE TABLE orders":                                        errReadOnly,
			"KILL QUERY WHERE 0":                                           errReadOnly,
			"/* SELECT */ KILL QUERY WHERE 0":                              errReadOnly,
			"# SELECT\nKILL QUERY WHERE 0":                                 errReadOnly,
			"SYSTEM FLUSH LOGS":                                            errReadOnly,
			"SET max_threads = 1":                                          errReadOnly,
			"GRANT SELECT ON *.* TO glint":                                 errReadOnly,
			"SELECT 1; DROP TABLE orders":                                  errStatement,
			"SELECT 1; SELECT 2":                                           errStatement,
			"SELECT * FROM url(" + address + ")":                           errElsewhere,
			"SELECT * FROM (SELECT * FROM url(" + address + "))":           errElsewhere,
			"SELECT * FROM remote('127.0.0.1:9000', 'system', 'one')":      errElsewhere,
			"SELECT * FROM file('x.csv', 'CSV', 'a Int8')":                 errElsewhere,
			"DESCRIBE url(" + address + ")":                                errDescribe,
			"DESC TABLE url(" + address + ")":                              errDescribe,
			"SELECT 1 FORMAT CSV":                                          errFormat,
			"SELECT 1 SETTINGS max_threads = 1 FORMAT TabSeparated":        errFormat,
			"SELECT 1 INTO OUTFILE 'x.csv'":                                errOutfile,
		} {
			result, err := anyone(db).Query(t.Context(), sql, nil, usual)
			var got *source.QueryError
			if !errors.As(err, &got) || got.Message != want.Message {
				t.Errorf("%s: got %s, %v", sql, written(result), err)
			}
		}
		if result, err := anyone(db).Query(t.Context(), "SELECT id FROM orders", nil, usual); err != nil || written(result) != "id uint64\n1" {
			t.Errorf("got %s, %v", written(result), err)
		}
	})
}

func TestSettings(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		reader := configFor(db, db.User(t, "", "SELECT ON "+db.Name+".*"))
		join := "SELECT b.x AS x FROM (SELECT 1 x) a LEFT JOIN (SELECT 2 x) b ON a.x = b.x"
		for sql, want := range map[string]string{
			join:                                  "x uint8\n0",
			join + " SETTINGS join_use_nulls = 1": "x uint8\nNULL",
			join + " settings `join_use_nulls` = true, max_threads = 0x2;":                                                 "x uint8\nNULL",
			"SELECT getSetting('max_threads') a SETTINGS max_threads = '3'":                                                "a uint8\n3",
			"SELECT getSetting('max_threads') a SETTINGS max_threads = 1_0":                                                "a uint8\n10",
			"SELECT getSetting('join_use_nulls') a SETTINGS join_use_nulls = DEFAULT":                                      "a bool\nfalse",
			"SELECT dummy FROM system.one SETTINGS additional_table_filters = {'system.one': 'dummy = 1'}":                 "dummy uint8",
			"SELECT toString(toDateTime(0)) a SETTINGS session_timezone = 'Asia/Riyadh'":                                   "a string\n1970-01-01 03:00:00",
			"SELECT number % 2 a, count() b FROM numbers(3) GROUP BY ROLLUP(a) ORDER BY a SETTINGS group_by_use_nulls = 1": "a uint8 | b uint64\n0 | 2\n1 | 1\nNULL | 3",
			"SELECT 1 AS settings": "settings uint8\n1",
		} {
			if result, err := reader.Query(t.Context(), sql, nil, usual); err != nil || written(result) != want {
				t.Errorf("%s: got %s, %v, want %s", sql, written(result), err, want)
			}
		}

		// Names that sign in, choose what's read, or lift a limit.
		for _, name := range []string{
			"user", "password", "role", "session_id", "quota_key", "database", "query", "query_id", "default_format", "param_x", "readonly", "allow_ddl",
			"max_execution_time", "max_result_rows", "max_result_bytes", "result_overflow_mode", "timeout_overflow_mode", "extremes", "dialect",
			"wait_end_of_query", "output_format_json_quote_64bit_integers", "http_write_exception_in_output_format", "log_comment", "nothing_like_it",
		} {
			for _, sql := range []string{"SELECT currentUser() SETTINGS " + name + " = '0'", "SELECT * FROM (SELECT currentUser() SETTINGS `" + name + "` = 0)"} {
				result, err := anyone(db).Query(t.Context(), sql, nil, usual)
				var got *source.QueryError
				// 24.8 ignores an unknown name inside a subquery, and it does nothing.
				ignored := strings.Contains(sql, "FROM (") && err == nil && *result.Rows[0][0] == clickhousetest.Username
				if !errors.As(err, &got) && !ignored {
					t.Errorf("%s: got %s, %v", sql, written(result), err)
				}
			}
		}

		nested := "SELECT * FROM (" + join + " SETTINGS join_use_nulls = 1)"
		_, err := reader.Query(t.Context(), nested, nil, usual)
		var got *source.QueryError
		if !errors.As(err, &got) || got.Message != "Move SETTINGS to the end of the query. There it applies to all of it." || got.Position != 90 {
			t.Errorf("got %v at %d", err, got.Position)
		}
		// An admin can allow one, and it then applies only there.
		allowed := configFor(db, db.User(t, "join_use_nulls CHANGEABLE_IN_READONLY", "SELECT ON "+db.Name+".*"))
		if result, err := allowed.Query(t.Context(), nested, nil, usual); err != nil || written(result) != "x uint8\nNULL" {
			t.Errorf("got %s, %v", written(result), err)
		}
		if _, err := allowed.Query(t.Context(), "SELECT * FROM (SELECT 1 SETTINGS max_execution_time = 0)", nil, usual); err == nil || err.Error() != "Leave out max_execution_time. Glint sets it." {
			t.Errorf("got %v", err)
		}
		// One whose profile only reads can't be given ClickHouse's stricter setting.
		looser := configFor(db, db.User(t, "readonly = 2", "SELECT ON "+db.Name+".*"))
		if result, err := looser.Query(t.Context(), join+" SETTINGS join_use_nulls = 1", nil, usual); err != nil || written(result) != "x uint8\nNULL" {
			t.Errorf("got %s, %v", written(result), err)
		}
	})
}

func TestTotals(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		cfg := configFor(db, db.User(t, "", "SELECT ON "+db.Name+".*"))
		for sql, want := range map[string]string{
			"SELECT number % 2 k, count() n FROM numbers(5) GROUP BY k WITH TOTALS ORDER BY k":                 "k uint8 | n uint64\n0 | 3\n1 | 2\ntotals: 0 | 5",
			"SELECT number % 2 k, count() n FROM numbers(5) GROUP BY k WITH ROLLUP ORDER BY k, n":              "k uint8 | n uint64\n0 | 3\n0 | 5\n1 | 2",
			"SELECT n FROM (SELECT number % 2 k, count() n FROM numbers(5) GROUP BY k WITH TOTALS) ORDER BY n": "n uint64\n2\n3\ntotals: 5",
		} {
			if result, err := cfg.Query(t.Context(), sql, nil, usual); err != nil || written(result) != want {
				t.Errorf("%s: got %s, %v", sql, written(result), err)
			}
		}
		few := usual
		few.Rows = 2
		result, err := cfg.Query(t.Context(), "SELECT number k, count() n FROM numbers(200000) GROUP BY k WITH TOTALS ORDER BY k", nil, few)
		if err != nil || written(result) != "k uint64 | n uint64\n0 | 1\n1 | 1\ntruncated" {
			t.Errorf("got %s, %v", written(result), err)
		}
	})
}

func TestLimits(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		cfg := configFor(db, db.User(t, "", "SELECT ON "+db.Name+".*"))
		limits := source.Limits{Duration: time.Second, Rows: 100, Bytes: 100_000}
		for name, test := range map[string]struct {
			sql       string
			rows      int
			truncated bool
		}{
			"exactly as many":  {"SELECT number FROM numbers(100)", 100, false},
			"one more":         {"SELECT number FROM numbers(101)", 100, true},
			"without an end":   {"SELECT number FROM numbers(1000000000000)", 100, true},
			"too many bytes":   {"SELECT repeat('x', 40000) FROM numbers(50)", 2, true},
			"many more bytes":  {"SELECT repeat('x', 40000) FROM numbers(90)", 2, true},
			"escaped, but few": {"SELECT repeat('\\0', 1000) FROM numbers(50)", 50, false},
		} {
			start := time.Now()
			result, err := cfg.Query(t.Context(), test.sql, nil, limits)
			if err != nil || len(result.Rows) != test.rows || result.Truncated != test.truncated || time.Since(start) > 2*time.Second {
				t.Errorf("%s: got %d rows, truncated %v, %v after %s", name, result.Count(), result != nil && result.Truncated, err, time.Since(start))
			}
		}
		for _, size := range []string{"200", "50000"} {
			if _, err := cfg.Query(t.Context(), "SELECT repeat(repeat('x', 1000), "+size+")", nil, limits); !errors.Is(err, errLargeRow) {
				t.Errorf("%s: got %v", size, err)
			}
		}
		start := time.Now()
		_, err := cfg.Query(t.Context(), "SELECT sum(sleepEachRow(0.05)) FROM numbers(200) SETTINGS max_block_size = 1", nil, limits)
		if err == nil || err.Error() != "The query was cancelled because it ran for longer than 1s." || time.Since(start) > 3*time.Second {
			t.Errorf("got %v after %s", err, time.Since(start))
		}
		// An error after some rows isn't part of a result.
		if result, err := cfg.Query(t.Context(), "SELECT throwIf(number = 70000, 'Too far') FROM numbers(80000) SETTINGS max_block_size = 10", nil, source.Limits{Duration: 10 * time.Second, Rows: 100_000, Bytes: 1 << 20}); err == nil || err.Error() != "Too far." {
			t.Errorf("got %d rows, %v", result.Count(), err)
		}
	})
}

func TestCancellingStopsTheQuery(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		cfg := configFor(db, db.User(t, "", "SELECT ON "+db.Name+".*"))
		running := func() string {
			result, err := anyone(db).Query(t.Context(), "SELECT count() FROM system.processes WHERE user = '"+cfg.Username+"'", nil, usual)
			if err != nil {
				t.Fatal(err)
			}
			return *result.Rows[0][0]
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		ended := make(chan error, 1)
		go func() {
			_, err := cfg.Query(ctx, "SELECT sum(sleepEachRow(0.1)) FROM numbers(200) SETTINGS max_block_size = 1", nil, usual)
			ended <- err
		}()
		wait := func(want string) {
			for start := time.Now(); running() != want; time.Sleep(50 * time.Millisecond) {
				if time.Since(start) > 5*time.Second {
					t.Fatalf("still %s running, want %s", running(), want)
				}
			}
		}
		wait("1")
		cancel()
		if err := <-ended; !errors.Is(err, context.Canceled) {
			t.Errorf("got %v", err)
		}
		wait("0")
	})
}

func TestQueryErrors(t *testing.T) {
	clickhousetest.OnEach(t, func(t *testing.T, db *clickhousetest.Database) {
		cfg := configFor(db, db.User(t, "", "SELECT ON "+db.Name+".*"))
		for sql, want := range map[string]string{
			"SELECT 'é',\n  FORM t WHERE":                "Syntax error at the end of the query. @27",
			"SELECT 'é' FROM t WHER x = 1":               "Syntax error near “x”. @24",
			"SELECT (1":                                  "Syntax error: unmatched parentheses. @8",
			"SELECT 'é', 'abc":                           "Syntax error: single quoted string is not closed. @13",
			"SELECT 1 /* a":                              "Syntax error: multiline comment is not closed. @10",
			"SELECT 1 $":                                 "Syntax error near “$”. @10",
			"SELECT throwIf(1, 'a in query b')":          "a in query b. @0",
			"SELECT 1 + 'a'":                             "Illegal types UInt8 and String of arguments of function plus. @0",
			"SELECT nope" + strings.Repeat(" ", 100_000): "Unknown expression identifier 'nope'. @0",
			"SELECT 1" + strings.Repeat(" ", 200_000):    "This SQL is too long. ClickHouse takes up to 128 KB. @0",
			"SELECT * FROM nowhere.t":                    "Database nowhere does not exist. @0",
			"SELECT 1 SETTINGS nothing_like_it = 1":      "Setting nothing_like_it is neither a builtin setting nor started with the prefix 'SQL_' registered for user-defined settings. @0",
		} {
			_, err := cfg.Query(t.Context(), sql, nil, usual)
			var got *source.QueryError
			if !errors.As(err, &got) || fmt.Sprintf("%s @%d", strings.ReplaceAll(got.Message, "`", "'"), got.Position) != want {
				t.Errorf("%s: got %v, want %s", sql, err, want)
			}
		}
		// The two versions quote names differently.
		for sql, want := range map[string]string{
			"SELECT nope FROM numbers(1)":                                   "Unknown expression identifier |nope|.",
			"SELECT count(1), number FROM numbers(1)":                       "is not under aggregate function and not in GROUP BY keys.",
			"SELECT toUInt8(concat('a', toString(number))) FROM numbers(1)": "Cannot parse string |a0| as UInt8",
			"SELECT nofn(1)": "Function with name |nofn| does not exist. Maybe you meant",
		} {
			_, err := cfg.Query(t.Context(), sql, nil, usual)
			var got *source.QueryError
			if !errors.As(err, &got) {
				t.Errorf("%s: got %v", sql, err)
				continue
			}
			text := strings.NewReplacer("'", "|", "`", "|").Replace(got.Message + " " + got.Hint)
			if !strings.Contains(text, want) || strings.Contains(text, "SELECT") || strings.Contains(text, "FUNCTION") || strings.Contains(text, "version") {
				t.Errorf("%s: got %s", sql, text)
			}
		}
		cfg.Database = "gone"
		if _, err := cfg.Query(t.Context(), "SELECT 1", nil, usual); said(err) != `There is no database named "gone" on this server.` {
			t.Errorf("got %v", err)
		}
	})
}

func TestBrokenAnswers(t *testing.T) {
	server := func(answer string) Config {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.Copy(io.Discard, r.Body)
			switch answer {
			case "nothing":
				<-r.Context().Done()
			case "hang up":
				panic(http.ErrAbortHandler)
			}
			w.Header().Set("X-ClickHouse-Format", "JSONCompact")
			fmt.Fprint(w, answer)
		}))
		t.Cleanup(s.Close)
		return at(t, s.URL)
	}
	for text, want := range map[string]string{
		`{"meta": [{"name": "a", "type": "UInt8"}], "data": [[1], [2]], "statistics": {"elapsed": 1}, "extra": [1]}`: "",
		`{"meta": [{"name": "a", "type": "UInt8"}], "data": [[1], [`:                                                 errLost.Message,
		`{"meta": [{"name": "a", "type": "UInt8"}], "data": [[1]]`:                                                   errLost.Message,
		"hang up": errLost.Message,
	} {
		if _, err := server(text).Query(t.Context(), "SELECT 1", nil, usual); (err != nil) != (want != "") || err != nil && err.Error() != want {
			t.Errorf("%s: got %v", text, err)
		}
	}
	// It never answers. A service that's waking up gets the time it's given.
	for wait, least := range map[time.Duration]time.Duration{0: answerGrace, time.Second: answerGrace + time.Second} {
		start := time.Now()
		_, err := server("nothing").Query(t.Context(), "SELECT 1", nil, source.Limits{Duration: time.Millisecond, Rows: 1, Bytes: 1, Wait: wait})
		var connectErr *source.ConnectError
		if took := time.Since(start); !errors.As(err, &connectErr) || !strings.HasPrefix(err.Error(), "The server didn't answer.") || took < least || took > least+time.Second {
			t.Errorf("got %v after %s", err, took)
		}
	}
}
