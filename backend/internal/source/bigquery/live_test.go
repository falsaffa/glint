package bigquery

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
)

// These tests use the real BigQuery, for what only Google can answer. They run
// with `make test-bigquery`, and are skipped without a key.

const liveDataset = "glint_tests"

var liveLimits = source.Limits{Duration: 30 * time.Second, Rows: 100, Bytes: 1_000_000}

func live(t *testing.T) Config {
	t.Helper()
	text := os.Getenv("GLINT_TEST_BIGQUERY_KEY")
	if text == "" {
		t.Skip("run this with `make test-bigquery`")
	}
	key, err := ParseKey(text)
	if err != nil {
		t.Fatal(err)
	}
	return Config{Project: key.Project, Key: text}
}

// write runs SQL that changes the tests' own dataset, which Glint never does.
func (cfg Config) write(t *testing.T, sql string) {
	t.Helper()
	body := cfg.request(sql, nil)
	body["timeoutMs"] = 25_000
	if err := cfg.call(t.Context(), cancelScope, http.MethodPost, "/queries", nil, body, nil); err != nil {
		var refused *apiError
		if errors.As(err, &refused) {
			t.Fatalf("set up: %s", refused.message)
		}
		t.Fatal(err)
	}
}

var setup sync.Mutex

// liveSetup makes the dataset once. It's kept between runs.
func liveSetup(t *testing.T) Config {
	t.Helper()
	cfg := live(t)
	setup.Lock()
	defer setup.Unlock()
	err := cfg.read(t.Context(), "/datasets/"+liveDataset+"/tables/setup_1", nil, nil)
	if err == nil {
		return cfg
	}
	cfg.write(t, `CREATE SCHEMA IF NOT EXISTS glint_tests OPTIONS (location = 'US', description = "Made by Glint's own tests")`)
	cfg.write(t, `CREATE OR REPLACE TABLE glint_tests.customers (
		id INT64 NOT NULL OPTIONS (description = "The customer's number"), name STRING,
		device STRUCT<category STRING, os STRUCT<name STRING, version INT64>>,
		visits ARRAY<STRUCT<page STRING, seconds FLOAT64>>,
		PRIMARY KEY (id) NOT ENFORCED) OPTIONS (description = 'People who buy things')`)
	cfg.write(t, `CREATE OR REPLACE TABLE glint_tests.orders (
		id INT64, customer_id INT64 REFERENCES glint_tests.customers (id) NOT ENFORCED, status STRING, total NUMERIC, score FLOAT64,
		is_paid BOOL, ordered_on DATE, ordered_at DATETIME, paid_at TIMESTAMP)`)
	cfg.write(t, `INSERT glint_tests.orders
		SELECT n, 1, IF(MOD(n, 3) = 0, 'refunded', 'paid'), n * NUMERIC '1.25', n / 4, MOD(n, 2) = 0,
			DATE_ADD(DATE '2026-01-01', INTERVAL n DAY), DATETIME_ADD(DATETIME '2026-01-01 12:00:00', INTERVAL n DAY),
			TIMESTAMP_ADD(TIMESTAMP '2026-01-01 02:00:00+00', INTERVAL n DAY)
		FROM UNNEST(GENERATE_ARRAY(0, 99)) AS n`)
	cfg.write(t, `CREATE OR REPLACE VIEW glint_tests.paid_orders AS SELECT * FROM glint_tests.orders WHERE is_paid`)
	cfg.write(t, `CREATE OR REPLACE TABLE glint_tests.events_20261201 AS SELECT 'a' AS event_name`)
	cfg.write(t, `CREATE OR REPLACE TABLE glint_tests.events_20261202 AS SELECT 'b' AS event_name, 1 AS value`)
	cfg.write(t, `CREATE OR REPLACE TABLE glint_tests.setup_1 AS SELECT 1 AS done`)
	return cfg
}

func TestLiveSchema(t *testing.T) {
	t.Parallel()
	cfg := liveSetup(t)
	report, err := cfg.Test(t.Context())
	if err != nil || report.SeesNothing || !report.CanWrite {
		t.Errorf("testing gave %+v, %v", report, err)
	}
	schema, err := cfg.ReadSchema(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, table := range schema.Tables {
		if table.Schema != liveDataset {
			continue
		}
		line := table.Name + " " + table.Kind + ":"
		for _, c := range table.Columns {
			line += " " + c.Name + "=" + c.Type
			if c.PrimaryKeyPosition != nil {
				line += "(key)"
			}
		}
		got = append(got, line)
		if table.Name == "customers" && (table.Comment != "People who buy things" || table.Columns[0].Comment != "The customer's number" || table.Columns[0].Nullable) {
			t.Errorf("customers is %+v", table)
		}
	}
	want := `customers table: id=INT64(key) name=STRING device=STRUCT<category STRING, os STRUCT<name STRING, version INT64>> device.category=STRING device.os=STRUCT<name STRING, version INT64> device.os.name=STRING device.os.version=INT64 visits=ARRAY<STRUCT<page STRING, seconds FLOAT64>>
events_* table: event_name=STRING value=INT64
orders table: id=INT64 customer_id=INT64 status=STRING total=NUMERIC score=FLOAT64 is_paid=BOOL ordered_on=DATE ordered_at=DATETIME paid_at=TIMESTAMP
paid_orders view: id=INT64 customer_id=INT64 status=STRING total=NUMERIC score=FLOAT64 is_paid=BOOL ordered_on=DATE ordered_at=DATETIME paid_at=TIMESTAMP
setup_1 table: done=INT64`
	if text := strings.Join(got, "\n"); text != want {
		t.Errorf("got\n%s\nwant\n%s", text, want)
	}
	if len(schema.ForeignKeys) != 1 || schema.ForeignKeys[0].Target.Name != "customers" || schema.ForeignKeys[0].Columns[0] != "customer_id" {
		t.Errorf("foreign keys are %+v", schema.ForeignKeys)
	}
}

func TestLiveValues(t *testing.T) {
	t.Parallel()
	cfg := live(t)
	result, err := cfg.Query(t.Context(), `SELECT 9007199254740993 AS i, NUMERIC '1.25' AS n, 0.1 AS f, IEEE_DIVIDE(1, 0) AS inf, TRUE AS b,
		DATE '2026-01-31' AS d, DATETIME '2026-01-31 09:30:00.25' AS dt, TIMESTAMP '2026-01-31 09:30:00+02' AS ts, TIME '09:30:00' AS t,
		STRUCT('a"<' AS x, 9007199254740993 AS y, TIMESTAMP '2026-01-31 09:30:00+02' AS z) AS r, [1, 2] AS l, ['é'] AS s, JSON '{"a": 1}' AS j, b'hi' AS raw,
		CAST(NULL AS STRING) AS nothing, '' AS empty, [STRUCT(1 AS a, NULL AS b)] AS rs`, nil, liveLimits)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"i int64": "9007199254740993", "n numeric": "1.25", "f float64": "0.1", "inf float64": "Infinity", "b bool": "true",
		"d date": "2026-01-31", "dt datetime": "2026-01-31 09:30:00.25", "ts timestamp": "2026-01-31 07:30:00+00", "t time": "09:30:00",
		"r struct": `{"x":"a\"<","y":9007199254740993,"z":"2026-01-31 07:30:00+00"}`, "l array": "[1,2]", "s array": `["é"]`,
		"j json": `{"a":1}`, "raw bytes": "aGk=", "nothing string": "NULL", "empty string": "", "rs array": `[{"a":1,"b":null}]`,
	}
	for i, c := range result.Columns {
		got := "NULL"
		if v := result.Rows[0][i]; v != nil {
			got = *v
		}
		if key := c.Name + " " + c.Type; got != want[key] {
			t.Errorf("%s is %q, want %q", key, got, want[key])
		}
	}
}

// The website writes SQL like this to count a column's values. See
// website/src/features/query/countInSql.ts.
func TestLiveCounting(t *testing.T) {
	t.Parallel()
	cfg := live(t)
	count := func(name, sql string) string {
		result, err := cfg.Query(t.Context(), "SELECT "+name+", count(*) AS count\nFROM (\n"+sql+"\n) AS q\nGROUP BY "+name+"\nORDER BY "+name, nil, liveLimits)
		if err != nil {
			return err.Error()
		}
		var got []string
		for _, row := range result.Rows {
			got = append(got, *row[0]+" "+*row[1])
		}
		return result.Columns[1].Name + ": " + strings.Join(got, ", ")
	}
	const want = "count: 1.5 1, 2.5 2"
	for name, sql := range map[string]string{
		"total":   "  SELECT total FROM UNNEST([1.5, 2.5, 2.5]) AS total -- all of them",
		"`order`": "  # by hand\n  WITH big AS (SELECT n AS `order` FROM UNNEST([1.5, 2.5, 2.5]) AS n) SELECT `order` FROM big ORDER BY 1",
		"`Größe`": `SELECT n AS ` + "`Größe`" + `, """a` + "\n" + `b""" AS note FROM UNNEST([NUMERIC '1.5', NUMERIC '2.5', 2.5]) AS n`,
		"piped":   "  FROM UNNEST([1.5, 2.5, 2.5]) AS piped |> SELECT piped",
	} {
		if got := count(name, sql); got != want {
			t.Errorf("counting %s gave %q, want %q", name, got, want)
		}
	}
	// The website doesn't offer to count a column without a name.
	if got := count("f0_", "SELECT n * 2 FROM UNNEST([1, 2]) AS n"); !strings.Contains(got, "f0_") || strings.HasPrefix(got, "count:") {
		t.Errorf("a column without a name gave %q", got)
	}
}

func TestLiveWritesAreRefused(t *testing.T) {
	t.Parallel()
	cfg := liveSetup(t)
	count := func() string {
		result, err := cfg.Query(t.Context(), `SELECT COUNT(*) FROM glint_tests.setup_1 WHERE RAND() >= 0`, nil, liveLimits)
		if err != nil {
			t.Fatal(err)
		}
		return *result.Rows[0][0]
	}
	before := count()
	for _, sql := range []string{
		"INSERT glint_tests.setup_1 VALUES (2)", "UPDATE glint_tests.setup_1 SET done = 2 WHERE TRUE", "DELETE glint_tests.setup_1 WHERE TRUE",
		"MERGE glint_tests.setup_1 s USING (SELECT 5 AS a) n ON s.done = n.a WHEN NOT MATCHED THEN INSERT VALUES (5)",
		"TRUNCATE TABLE glint_tests.setup_1", "DROP TABLE glint_tests.setup_1", "ALTER TABLE glint_tests.setup_1 ADD COLUMN x INT64",
		"CREATE TABLE glint_tests.made AS SELECT 1 AS a", "CREATE TEMP TABLE made AS SELECT 1 AS a", "CREATE SCHEMA glint_tests_made",
		"BEGIN INSERT glint_tests.setup_1 VALUES (7); END", "EXECUTE IMMEDIATE 'INSERT glint_tests.setup_1 VALUES (8)'",
		"EXPORT DATA OPTIONS (uri = 'gs://glint-none/*.csv', format = 'CSV') AS SELECT 1 AS a",
	} {
		// Google has to refuse it too, should Glint ever let it through.
		err := cfg.call(t.Context(), readScope, http.MethodPost, "/queries", nil, cfg.request(sql, nil), nil)
		var refused *apiError
		if !errors.As(err, &refused) || refused.status != http.StatusForbidden && refused.status != http.StatusBadRequest {
			t.Errorf("Google gave %v for %s", err, sql)
		}
		_, err = cfg.Query(t.Context(), sql, nil, liveLimits)
		if !errors.Is(err, errReadOnly) && !errors.Is(err, errOneStatement) {
			t.Errorf("%s: %v", sql, err)
		}
	}
	for _, sql := range []string{"SELECT 1; SELECT 2", "SELECT 1; INSERT glint_tests.setup_1 VALUES (9)"} {
		if _, err := cfg.Query(t.Context(), sql, nil, liveLimits); err == nil {
			t.Errorf("%s ran", sql)
		} else {
			t.Logf("%s: %v", sql, err)
		}
	}
	if after := count(); after != before {
		t.Errorf("the table went from %s rows to %s", before, after)
	}
}

func TestLiveErrors(t *testing.T) {
	t.Parallel()
	cfg := liveSetup(t)
	tests := []struct{ sql, message, at string }{
		{"SELECT 'éé',\n\tnope FROM glint_tests.orders", "Unrecognized name: nope", "nope"},
		{"SELEC 1", "Unexpected identifier", "SELEC"},
		{"SELECT * FROM glint_tests.gone", "Not found: Table", ""},
		{"SELECT 1/0", "division by zero", ""},
	}
	for _, tt := range tests {
		_, err := cfg.Query(t.Context(), tt.sql, nil, liveLimits)
		var e *source.QueryError
		if !errors.As(err, &e) || !strings.Contains(e.Message, tt.message) || strings.Contains(e.Message, " at [") {
			t.Errorf("%q gave %v", tt.sql, err)
			continue
		}
		if tt.at != "" && !strings.HasPrefix(string([]rune(tt.sql)[max(e.Position, 1)-1:]), tt.at) {
			t.Errorf("%q was placed at %d", tt.sql, e.Position)
		}
	}
	small := cfg
	small.MaxBytes = 10 << 20
	_, err := small.Query(t.Context(), "SELECT title, comment FROM `bigquery-public-data.samples.wikipedia` LIMIT 1", nil, liveLimits)
	if err == nil || err.Error() != "This query would read 18 GB of data, and this connection allows 10 MB for each query." {
		t.Errorf("over the limit gave %v", err)
	}

	elsewhere := cfg
	elsewhere.Project = "glint-no-such-project-1"
	_, err = elsewhere.Test(t.Context())
	t.Logf("another project: %v; %+v", err, errors.Unwrap(err))
	var connectErr *source.ConnectError
	if !errors.As(err, &connectErr) {
		t.Errorf("another project gave %v", err)
	}
}

func TestLiveLimitsAndCancelling(t *testing.T) {
	cfg := live(t)
	const slow = "SELECT COUNT(*) FROM UNNEST(GENERATE_ARRAY(1, 1000000)) a, UNNEST(GENERATE_ARRAY(1, 1000000)) b WHERE MOD(a * b, 7) = 3 AND RAND() < 2"
	t.Run("rows", func(t *testing.T) {
		t.Parallel()
		result, err := cfg.Query(t.Context(), "SELECT n FROM UNNEST(GENERATE_ARRAY(1, 250)) AS n ORDER BY n", nil, liveLimits)
		if err != nil || len(result.Rows) != 100 || !result.Truncated || *result.Rows[99][0] != "100" {
			t.Errorf("got %d rows, %v", len(result.Rows), err)
		}
	})
	t.Run("time", func(t *testing.T) {
		t.Parallel()
		start := time.Now()
		_, err := cfg.Query(t.Context(), slow, nil, source.Limits{Duration: 4 * time.Second, Rows: 1, Bytes: 100})
		if err == nil || !strings.Contains(err.Error(), "longer than 4s") || time.Since(start) > 6*time.Second {
			t.Errorf("after %s: %v", time.Since(start), err)
		}
	})
	t.Run("cancel", func(t *testing.T) {
		t.Parallel()
		ctx, cancel := context.WithCancel(t.Context())
		time.AfterFunc(3*time.Second, cancel)
		start := time.Now()
		if _, err := cfg.Query(ctx, slow, nil, liveLimits); !errors.Is(err, context.Canceled) || time.Since(start) > 4*time.Second {
			t.Errorf("after %s: %v", time.Since(start), err)
		}
	})
	t.Cleanup(func() {
		// Both slow queries stop in BigQuery, well before their work is done.
		deadline := time.Now().Add(40 * time.Second)
		for {
			var running struct {
				Jobs []struct{} `json:"jobs"`
			}
			q := url.Values{"stateFilter": {"running"}}
			if err := cfg.call(context.Background(), cancelScope, http.MethodGet, "/jobs", q, nil, &running); err != nil {
				t.Error(err)
				return
			}
			if len(running.Jobs) == 0 {
				return
			}
			if time.Now().After(deadline) {
				t.Errorf("%d queries are still running", len(running.Jobs))
				return
			}
			time.Sleep(time.Second)
		}
	})
}
