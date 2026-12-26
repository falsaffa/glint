package server_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/server"
	"github.com/falsaffa/glint/backend/internal/testdb"
)

// Every address on the website's port sends the headers, whatever answers it.
func TestSecurityHeaders(t *testing.T) {
	script := "\n  document.title = 'x';\n"
	base := serve(t, server.WithWebsite(server.API(noAuth, server.Services{}, ok, ok), http.NotFoundHandler(), fstest.MapFS{
		"index.html":    {Data: []byte("<script>" + script + `</script><script type="module" src="/assets/app.js"></script>`)},
		"assets/app.js": {Data: []byte("script")},
	}, ""))
	sum := sha256.Sum256([]byte(script))
	hash := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
	for _, path := range []string{
		"/", "/charts/1", "/playground/charts", "/assets/app.js", "/assets/missing.js", "/healthz", "/auth/providers",
		"/invite/unknown", "/mcp", "/glint.v1.ChartService/GetChart",
	} {
		client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		res, err := client.Get(base + path)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		policy := map[string]string{}
		for _, part := range strings.Split(res.Header.Get("Content-Security-Policy"), "; ") {
			name, value, _ := strings.Cut(part, " ")
			policy[name] = value
		}
		for name, want := range map[string]string{
			"default-src":     "'none'",
			"script-src":      "'self' 'wasm-unsafe-eval' " + hash,
			"connect-src":     "'self'",
			"base-uri":        "'none'",
			"frame-ancestors": "'none'",
		} {
			if policy[name] != want {
				t.Errorf("%s: %s is %q, want %q", path, name, policy[name], want)
			}
		}
		if got := res.Header.Get("X-Frame-Options"); got != "DENY" {
			t.Errorf("%s: X-Frame-Options is %q", path, got)
		}
		if got := res.Header.Get("X-Content-Type-Options"); got != "nosniff" {
			t.Errorf("%s: X-Content-Type-Options is %q", path, got)
		}
	}
}

// With an image bucket, the policy allows its address for images and sending
// them, and nothing else. Without one, it doesn't.
func TestThePolicyAllowsOnlyTheImageBucket(t *testing.T) {
	web := fstest.MapFS{"index.html": {Data: []byte("index")}}
	for origin, want := range map[string]string{"": "'self'", "https://images.s3.us-east-1.amazonaws.com": "'self' https://images.s3.us-east-1.amazonaws.com"} {
		res, err := http.Get(serve(t, server.WithWebsite(server.API(noAuth, server.Services{}, ok, ok), http.NotFoundHandler(), web, origin)) + "/")
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		policy := map[string]string{}
		for _, part := range strings.Split(res.Header.Get("Content-Security-Policy"), "; ") {
			name, value, _ := strings.Cut(part, " ")
			policy[name] = value
		}
		if policy["img-src"] != want || policy["connect-src"] != want || policy["default-src"] != "'none'" {
			t.Errorf("with %q: %v", origin, policy)
		}
	}
}

// lockedBuffer is written by the server while a test reads it.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// captureLogs keeps everything logged during the test, at every level.
func captureLogs(t *testing.T) *lockedBuffer {
	logs := &lockedBuffer{}
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(before) })
	return logs
}

// adminExec runs SQL on the customer's database server, also while cleaning up.
func adminExec(t *testing.T, address, sql string) {
	t.Helper()
	ctx := context.WithoutCancel(t.Context())
	conn, err := pgx.Connect(ctx, address)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	if _, err := conn.Exec(ctx, sql); err != nil {
		t.Fatal(err)
	}
}

// Passwords, session tokens, and customers' rows are never logged, and a
// connection's password is never sent back, whether things work or fail.
func TestSecretsStaySecret(t *testing.T) {
	logs := captureLogs(t)
	m := newMCPApp(t)

	// A database whose user, password, and one row are easy to recognize. The
	// user belongs to the whole server, so it's dropped once the database is.
	password, row := "pw"+rand.Text(), "row"+rand.Text()
	role := "leak_" + strings.ToLower(rand.Text())
	var address string
	t.Cleanup(func() {
		if address != "" {
			u, _ := url.Parse(address)
			u.Path = "/postgres"
			adminExec(t, u.String(), "DROP ROLE "+role)
		}
	})
	created := testdb.NewSource(t)
	adminExec(t, created, "CREATE ROLE "+role+" LOGIN PASSWORD '"+password+"'")
	address = created
	adminExec(t, created, `CREATE TABLE people (name text); INSERT INTO people VALUES ('`+row+`'); GRANT SELECT ON people TO `+role)

	var received strings.Builder
	call := func(method, body string) (int, string) {
		t.Helper()
		res, err := m.person.Post(m.url+"/glint.v1."+method, "application/json", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		reply, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		received.Write(reply)
		return res.StatusCode, string(reply)
	}
	must := func(method, body string) string {
		t.Helper()
		code, reply := call(method, body)
		if code != http.StatusOK {
			t.Fatalf("%s: got %d %s", method, code, reply)
		}
		return reply
	}
	object := func(v map[string]any) string {
		out, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return string(out)
	}

	u, _ := url.Parse(address)
	port, _ := strconv.Atoi(u.Port())
	input := func(password string) map[string]any {
		return map[string]any{
			"name": "People", "host": u.Hostname(), "port": port, "database": strings.TrimPrefix(u.Path, "/"),
			"username": role, "password": password, "sslMode": "SSL_MODE_DISABLE",
		}
	}
	must("ConnectionService/TestConnection", object(map[string]any{"input": input(password)}))
	var made struct{ Connection struct{ ID string } }
	if err := json.Unmarshal([]byte(must("ConnectionService/CreateConnection", object(map[string]any{"input": input(password)}))), &made); err != nil {
		t.Fatal(err)
	}
	id := made.Connection.ID
	synced := func(want string) {
		t.Helper()
		for range 200 {
			if strings.Contains(must("ConnectionService/GetConnection", object(map[string]any{"id": id})), want) {
				return
			}
			time.Sleep(50 * time.Millisecond)
		}
		t.Fatalf("the sync never got to %s", want)
	}
	synced("SYNC_STATE_SUCCEEDED")
	must("ConnectionService/ListConnections", "{}")
	must("ConnectionService/UpdateConnection", object(map[string]any{"id": id, "input": input("")}))

	query := func(sql string) string {
		return must("QueryService/RunQuery", object(map[string]any{"connectionId": id, "sql": sql}))
	}
	if !strings.Contains(query("SELECT name FROM people"), row) {
		t.Error("the query didn't return the row, so this test proves nothing")
	}
	// Postgres puts the value in this error, which is for the user and not the logs.
	if !strings.Contains(query("SELECT name::int FROM people"), row) {
		t.Error("the error didn't name the row, so this test proves nothing")
	}
	folder := must("FolderService/CreateFolder", `{"name":"Leaks"}`)
	var in struct{ Folder struct{ ID string } }
	if err := json.Unmarshal([]byte(folder), &in); err != nil {
		t.Fatal(err)
	}
	var chart struct{ Chart struct{ ID string } }
	reply := must("ChartService/CreateChart", object(map[string]any{"folderId": in.Folder.ID, "input": map[string]any{
		"name": "People", "connectionId": id, "sql": "SELECT name::int FROM people", "config": `{"version":1,"type":"table"}`,
	}}))
	if err := json.Unmarshal([]byte(reply), &chart); err != nil {
		t.Fatal(err)
	}
	must("ChartService/RunChart", object(map[string]any{"chartId": chart.Chart.ID}))
	must("ChartService/AnalyzeChart", object(map[string]any{"chartId": chart.Chart.ID}))
	reply = must("ChartService/CreateChart", object(map[string]any{"folderId": in.Folder.ID, "input": map[string]any{
		"name": "Names", "connectionId": id, "sql": "SELECT name, 1 AS n FROM people",
		"config": `{"version":1,"type":"series","x":{"column":"name"},"series":[{"type":"bar","column":"n"}]}`,
	}}))
	if err := json.Unmarshal([]byte(reply), &chart); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(must("ChartService/AnalyzeChart", object(map[string]any{"chartId": chart.Chart.ID})), row) {
		t.Error("the analysis didn't name the row, so this test proves nothing")
	}
	use(t, m.connectAI(t, "read"), "run_query", map[string]any{"connection_id": id, "sql": "SELECT name::int FROM people"})

	// With the password changed in the database, everything that connects fails.
	adminExec(t, address, "ALTER ROLE "+role+" PASSWORD 'changed'")
	must("SchemaService/SyncSchema", object(map[string]any{"connectionId": id}))
	synced("SYNC_STATE_FAILED")
	call("QueryService/RunQuery", object(map[string]any{"connectionId": id, "sql": "SELECT name FROM people"}))
	if code, _ := call("ConnectionService/TestConnection", object(map[string]any{"input": input(password)})); code == http.StatusOK {
		t.Error("the old password still works, so this test proves nothing")
	}

	site, _ := url.Parse(m.url)
	session := m.person.Jar.Cookies(site)[0].Value
	must("SessionService/SignOut", "{}")

	logged := logs.String()
	if !strings.Contains(logged, "synced schema") || !strings.Contains(logged, "schema sync failed") {
		t.Fatalf("the logs weren't captured: %s", logged)
	}
	for name, secret := range map[string]string{"the password": password, "the session token": session, "a customer's row": row} {
		if strings.Contains(logged, secret) {
			t.Errorf("%s was logged", name)
		}
	}
	if strings.Contains(received.String(), password) {
		t.Error("the password was sent back")
	}
}
