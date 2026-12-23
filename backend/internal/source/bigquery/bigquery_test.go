package bigquery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/bigquery/bigquerytest"
)

var testLimits = source.Limits{Duration: 5 * time.Second, Rows: 100, Bytes: 100_000}

// serve gives a stand-in for Google and how to connect to it.
func serve(t *testing.T) (*bigquerytest.Server, Config) {
	t.Helper()
	s := bigquerytest.New()
	h := httptest.NewServer(s)
	t.Cleanup(h.Close)
	return s, Config{Project: bigquerytest.Project, Key: s.Key(), TestURL: h.URL}
}

func says(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil || !strings.Contains(err.Error(), want) {
		t.Errorf("got %v, want %q", err, want)
	}
}

func TestParseKey(t *testing.T) {
	good := bigquerytest.New().Key()
	with := func(field, value string) string {
		var file map[string]string
		if err := json.Unmarshal([]byte(good), &file); err != nil {
			t.Fatal(err)
		}
		file[field] = value
		out, _ := json.Marshal(file)
		return string(out)
	}
	key, err := ParseKey("\n " + good + "\n")
	if err != nil || key.Project != bigquerytest.Project || key.Email != bigquerytest.Email {
		t.Errorf("a good key: %+v, %v", key.Email, err)
	}
	for name, c := range map[string]struct{ text, want string }{
		"not JSON":        {"hunter2-secret", "isn't a service account key"},
		"a list":          {"[]", "isn't a service account key"},
		"half a file":     {good[:200], "isn't a service account key"},
		"a person":        {with("type", "authorized_user"), "different kind"},
		"another cloud":   {with("type", "external_account"), "different kind"},
		"no email":        {with("client_email", ""), "missing"},
		"a cut key":       {with("private_key", "-----BEGIN PRIVATE KEY-----\nhunter2-secret"), "can't be read"},
		"another domain":  {with("universe_domain", "evil.example"), "separate Google Cloud"},
		"a very long one": {strings.Repeat(" ", MaxKeyLength) + good, "too long"},
	} {
		_, err := ParseKey(c.text)
		if err == nil || !strings.Contains(err.Error(), c.want) || strings.Contains(err.Error(), "hunter2") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestConnecting(t *testing.T) {
	s, cfg := serve(t)
	report, err := cfg.Test(t.Context())
	if err != nil || !report.SeesNothing || report.CanWrite {
		t.Errorf("an empty project: %+v, %v", report, err)
	}
	s.Tables = []bigquerytest.Table{{Dataset: "shop", Name: "orders"}}
	if report, err = cfg.Test(t.Context()); err != nil || report != (source.Report{}) {
		t.Errorf("a read-only account: %+v, %v", report, err)
	}
	s.CanWrite = true
	if report, err = cfg.Test(t.Context()); err != nil || !report.CanWrite {
		t.Errorf("an account that can write: %+v, %v", report, err)
	}

	elsewhere := cfg
	elsewhere.Project = "someone-elses"
	_, err = elsewhere.Test(t.Context())
	says(t, err, `no project named "someone-elses"`)
	for want, refusal := range map[string]bigquerytest.Refusal{
		"BigQuery Job User": {Status: 403, Reason: "accessDenied", Message: "Access Denied: User does not have bigquery.jobs.create permission in project"},
		"BigQuery is off":   {Status: 403, Reason: "accessNotConfigured", Message: "BigQuery API has not been used"},
	} {
		s.Refuse = &refusal
		_, err = cfg.Test(t.Context())
		says(t, err, want)
	}
}

func TestRefusedKeyAndUnreachable(t *testing.T) {
	s, cfg := serve(t)
	s.RefuseKey = true
	_, err := cfg.Test(t.Context())
	says(t, err, "Google refused this key")
	cfg.TestURL = "http://localhost:1"
	_, err = cfg.Test(t.Context())
	says(t, err, "can't reach Google")
}

func TestReadSchema(t *testing.T) {
	s, cfg := serve(t)
	text := func(name string) bigquerytest.Field { return bigquerytest.Field{Name: name, Type: "STRING"} }
	s.Tables = []bigquerytest.Table{
		{Dataset: "shop", Name: "orders", Description: "Every order", Fields: []bigquerytest.Field{
			{Name: "id", Type: "INTEGER", Mode: "REQUIRED"},
			{Name: "device", Type: "RECORD", Fields: []bigquerytest.Field{text("category"), {Name: "ratio", Type: "FLOAT"}}},
			{Name: "items", Type: "RECORD", Mode: "REPEATED", Fields: []bigquerytest.Field{text("sku")}},
		}, Constraints: map[string]any{"primaryKey": map[string]any{"columns": []string{"id"}}}},
		{Dataset: "shop", Name: "paid", Kind: "VIEW", Fields: []bigquerytest.Field{text("a")}},
		{Dataset: "web", Name: "events_20261201", Fields: []bigquerytest.Field{text("old")}},
		{Dataset: "web", Name: "events_20261203", Fields: []bigquerytest.Field{text("new")}},
		{Dataset: "web", Name: "events_20261202", Fields: []bigquerytest.Field{text("old")}},
		{Dataset: "web", Name: "backup_20261202"},
		{Dataset: "web", Name: "order_12345678"},
		{Dataset: "web", Name: "order_12345679"},
	}
	schema, err := cfg.ReadSchema(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, table := range schema.Tables {
		line := table.Schema + "." + table.Name + " " + table.Kind
		for _, c := range table.Columns {
			line += "; " + c.Name + " " + c.Type
			if c.PrimaryKeyPosition != nil {
				line += " key"
			}
		}
		got = append(got, line)
	}
	want := []string{
		"shop.orders table; id INT64 key; device STRUCT<category STRING, ratio FLOAT64>; device.category STRING; device.ratio FLOAT64; items ARRAY<STRUCT<sku STRING>>",
		"shop.paid view; a STRING",
		"web.events_* table; new STRING",
		"web.backup_20261202 table",
		"web.order_12345678 table",
		"web.order_12345679 table",
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got\n%s", strings.Join(got, "\n"))
	}
	if n := len(s.Requests()); n != 0 {
		t.Errorf("reading the schema ran %d queries", n)
	}
}

func TestValues(t *testing.T) {
	s, cfg := serve(t)
	s.PageSize = 2
	record, list := bigquerytest.Record, bigquerytest.List
	s.Answer = func(bigquerytest.Request) bigquerytest.Answer {
		return bigquerytest.Answer{
			Fields: []bigquerytest.Field{
				{Name: "n", Type: "INTEGER"}, {Name: "at", Type: "TIMESTAMP"}, {Name: "local", Type: "DATETIME"},
				{Name: "tags", Type: "STRING", Mode: "REPEATED"},
				{Name: "who", Type: "RECORD", Fields: []bigquerytest.Field{{Name: "name", Type: "STRING"}, {Name: "age", Type: "INTEGER"}}},
			},
			Rows: [][]any{
				{"9007199254740993", "2026-01-31T07:30:00.000000Z", "2026-01-31T07:30:00.250000", list("a", "<b>"), record("Ada", "36")},
				{nil, nil, nil, list(), nil},
				{"3", nil, nil, list(), record(nil, nil)},
			},
		}
	}
	result, err := cfg.Query(t.Context(), "SELECT * FROM shop.t", nil, testLimits)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, c := range result.Columns {
		got = append(got, c.Name+" "+c.Type)
	}
	for _, row := range result.Rows {
		for _, v := range row {
			if v == nil {
				got = append(got, "null")
			} else {
				got = append(got, *v)
			}
		}
	}
	want := []string{
		"n int64", "at timestamp", "local datetime", "tags array", "who struct",
		"9007199254740993", "2026-01-31 07:30:00+00", "2026-01-31 07:30:00.25", `["a","<b>"]`, `{"name":"Ada","age":36}`,
		"null", "null", "null", "[]", "null",
		"3", "null", "null", "[]", `{"name":null,"age":null}`,
	}
	if !reflect.DeepEqual(got, want) || result.Truncated {
		t.Errorf("got %q, truncated %v", got, result.Truncated)
	}
	few := testLimits
	few.Rows = 2
	if result, err = cfg.Query(t.Context(), "SELECT * FROM shop.t", nil, few); err != nil || len(result.Rows) != 2 || !result.Truncated {
		t.Errorf("a row limit: %v", err)
	}
}

func TestOnlyReads(t *testing.T) {
	s, cfg := serve(t)
	s.Answer = func(r bigquerytest.Request) bigquerytest.Answer {
		if strings.Contains(r.SQL, "unreadable script") || strings.Contains(r.SQL, ";") {
			return bigquerytest.Answer{Statement: "SCRIPT"}
		}
		if strings.Contains(r.SQL, "unreadable write") {
			return bigquerytest.Answer{Statement: "INSERT"}
		}
		return bigquerytest.Answer{}
	}
	for _, sql := range []string{
		"INSERT INTO shop.t VALUES (1)", "CREATE TABLE shop.t (a INT64)", "DROP TABLE shop.t", "EXPORT DATA OPTIONS(uri='gs://x') AS SELECT 1",
		"DELETE FROM shop.t WHERE TRUE", "CALL shop.p()", "SELECT 1; SELECT 2", "SELECT unreadable script ((", "SELECT unreadable write ((",
	} {
		_, err := cfg.Query(t.Context(), sql, nil, testLimits)
		var queryErr *source.QueryError
		if !errors.As(err, &queryErr) {
			t.Errorf("%s: %v", sql, err)
		}
	}
	for _, r := range s.Requests() {
		if !r.DryRun {
			t.Errorf("ran %q", r.SQL)
		}
	}
	if _, err := cfg.Query(t.Context(), "WITH a AS (SELECT 1 AS x) SELECT x FROM a", nil, testLimits); err != nil {
		t.Error(err)
	}
	// Whatever arrives, the token that comes with SQL can only read.
	for _, r := range s.Requests() {
		if !r.ReadOnly() {
			t.Errorf("%q came with the scope %s", r.SQL, r.Scope)
		}
	}
}

func TestParams(t *testing.T) {
	s, cfg := serve(t)
	fixed := func(v source.Value) func(source.Type) (source.Value, error) {
		return func(source.Type) (source.Value, error) { return v, nil }
	}
	params := []source.Param{
		{Type: source.Date, Format: fixed(source.Value{Text: "2026-12-01"})},
		{Type: source.Text, Format: fixed(source.Value{List: []string{"paid", "'; DROP TABLE x"}})},
	}
	if _, err := cfg.Query(t.Context(), "SELECT 1 FROM shop.t WHERE a = @glint_1 AND b IN UNNEST(@glint_2)", params, testLimits); err != nil {
		t.Fatal(err)
	}
	want := map[string]bigquerytest.Param{
		"glint_1": {Type: "DATE", Text: "2026-12-01"},
		"glint_2": {Type: "ARRAY<STRING>", List: []string{"paid", "'; DROP TABLE x"}},
	}
	if got := s.Requests()[0].Params; !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v", got)
	}
	if _, err := cfg.Query(t.Context(), "SELECT 1", []source.Param{{Format: fixed(source.Value{})}}, testLimits); err == nil {
		t.Error("a parameter without a type was sent")
	}
}

func TestQueryErrors(t *testing.T) {
	s, cfg := serve(t)
	cfg.MaxBytes = 100 << 30
	var answer bigquerytest.Answer
	s.Answer = func(bigquerytest.Request) bigquerytest.Answer { return answer }
	ask := func() *source.QueryError {
		t.Helper()
		_, err := cfg.Query(t.Context(), "SELECT\n\tnonsense", nil, testLimits)
		var queryErr *source.QueryError
		if !errors.As(err, &queryErr) {
			t.Fatalf("got %v", err)
		}
		return queryErr
	}
	answer.Refusal = &bigquerytest.Refusal{Status: 400, Reason: "invalidQuery", Message: "Unrecognized name: nonsense at [2:9]"}
	if e := ask(); e.Message != "Unrecognized name: nonsense" || e.Position != 9 {
		t.Errorf("got %+v", e)
	}
	answer = bigquerytest.Answer{Bytes: 5 << 40}
	if e := ask(); !strings.Contains(e.Message, "would read 5.0 TB of data, and this connection allows 100 GB") {
		t.Errorf("got %+v", e)
	}
	cfg.MaxBytes = 0
	if _, err := cfg.Query(t.Context(), "SELECT 1", nil, testLimits); err != nil {
		t.Errorf("without a limit: %v", err)
	}
	if r := s.Requests(); r[0].MaxBytes != fmt.Sprint(100<<30) || r[len(r)-1].MaxBytes != "" {
		t.Error("the limit wasn't sent as it was set")
	}
}

func TestCancelling(t *testing.T) {
	s, cfg := serve(t)
	s.Answer = func(bigquerytest.Request) bigquerytest.Answer { return bigquerytest.Answer{Endless: true} }
	short := testLimits
	short.Duration = 300 * time.Millisecond
	_, err := cfg.Query(t.Context(), "SELECT 1", nil, short)
	says(t, err, "ran for longer than 300ms")

	ctx, cancel := context.WithCancel(t.Context())
	time.AfterFunc(200*time.Millisecond, cancel)
	if _, err := cfg.Query(ctx, "SELECT 1", nil, testLimits); !errors.Is(err, context.Canceled) {
		t.Errorf("got %v", err)
	}
	for deadline := time.Now().Add(5 * time.Second); len(s.Cancelled()) < 2; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("only %v were cancelled", s.Cancelled())
		}
	}
}

func TestPositionOf(t *testing.T) {
	for _, c := range []struct {
		sql          string
		line, column int
		want         int32
	}{
		{"SELECT x", 1, 8, 8}, {"é, x", 1, 4, 4}, {"a\nb c", 2, 3, 5}, {"\tx", 1, 9, 2}, {"a\tx", 1, 9, 3}, {"a", 1, 2, 2}, {"a", 3, 1, 0},
	} {
		if got := positionOf(c.sql, c.line, c.column); got != c.want {
			t.Errorf("%q at %d:%d is %d, want %d", c.sql, c.line, c.column, got, c.want)
		}
	}
}
