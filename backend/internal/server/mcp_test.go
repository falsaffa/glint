package server_test

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	sdkauth "github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/modelcontextprotocol/go-sdk/oauthex"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/gen/glint/v1/glintv1connect"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/dashboards"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/folders"
	"github.com/falsaffa/glint/backend/internal/queue"
	"github.com/falsaffa/glint/backend/internal/secret"
	"github.com/falsaffa/glint/backend/internal/server"
	"github.com/falsaffa/glint/backend/internal/settings"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/bigquery/bigquerytest"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

// mcpApp is a whole Glint, with an MCP server and a customer's database.
type mcpApp struct {
	*app
	mcpURL string
	// person is signed in on the website.
	person       *http.Client
	connectionID string
	conns        *connections.Service
}

func listen(t *testing.T) (net.Listener, *url.URL) {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	return l, &url.URL{Scheme: "http", Host: l.Addr().String()}
}

func newMCPApp(t *testing.T) *mcpApp {
	t.Helper()
	ctx := t.Context()
	pool, err := database.Open(ctx, testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(ctx, pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	conns, connectionID := newShop(t, pool)

	siteListener, site := listen(t)
	mcpListener, mcpURL := listen(t)
	provider := newFakeProvider(t)
	a := auth.New(auth.NewStore(pool), site, []auth.ProviderConfig{{
		Name: "pocketid", Label: "PocketID", IssuerURL: provider.url, ClientID: "glint", ClientSecret: "secret", IssuesAppTokens: true,
	}})
	services := server.Services{
		Connections: conns,
		Folders:     &folders.Service{Store: folders.NewStore(pool)},
		Charts:      &charts.Service{Store: charts.NewStore(pool), Runner: conns},
		Dashboards:  &dashboards.Service{Store: dashboards.NewStore(pool), Runner: conns},
		AppAddress:  mcpURL,
		Settings:    &settings.Service{Store: settings.NewStore(pool)},
	}
	if err := services.Settings.Store.SetMCPEnabled(ctx, true); err != nil {
		t.Fatal(err)
	}
	handler, err := server.MCP(a, services, ok, ok)
	if err != nil {
		t.Fatal(err)
	}
	for listener, h := range map[net.Listener]http.Handler{siteListener: server.API(a, services, ok, ok), mcpListener: handler} {
		srv := server.New("", h)
		go srv.Serve(listener)
		t.Cleanup(func() { srv.Close() })
	}
	m := &mcpApp{
		app: &app{url: site.String(), pool: pool, provider: provider}, mcpURL: mcpURL.String(),
		person: browser(t), connectionID: connectionID, conns: conns,
	}
	m.signIn(t, m.person)
	return m
}

// newShop connects a customer's database with two orders in it.
func newShop(t *testing.T, pool *pgxpool.Pool) (*connections.Service, string) {
	t.Helper()
	ctx := auth.WithUser(t.Context(), auth.User{Role: auth.RoleAdmin})
	address := testdb.NewSource(t)
	db, err := pgx.Connect(ctx, address)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close(ctx)
	if _, err := db.Exec(ctx, `CREATE TABLE orders (id int PRIMARY KEY, region text, total numeric);
		CREATE TABLE refunds (id int); INSERT INTO orders VALUES (1, 'North', 10.50), (2, NULL, 4)`); err != nil {
		t.Fatal(err)
	}
	q, err := queue.Start()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(q.Close)
	box, err := secret.NewBox("0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatal(err)
	}
	store := connections.NewStore(pool, box)
	syncer, err := connections.NewSyncer(ctx, store, q.JetStream)
	if err != nil {
		t.Fatal(err)
	}
	syncCtx, stop := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { syncer.Run(syncCtx); close(done) }()
	t.Cleanup(func() { stop(); <-done })
	conns := &connections.Service{
		Store: store, Syncer: syncer, Limits: source.Limits{Duration: 5 * time.Second, Rows: 1000, Bytes: 1 << 20},
	}

	u, _ := url.Parse(address)
	port, _ := strconv.Atoi(u.Port())
	password, _ := u.User.Password()
	res, err := conns.CreateConnection(ctx, connect.NewRequest(&glintv1.CreateConnectionRequest{Input: &glintv1.ConnectionInput{
		Name: "Shop", Host: u.Hostname(), Port: uint32(port), Database: strings.TrimPrefix(u.Path, "/"),
		Username: u.User.Username(), Password: password, SslMode: glintv1.SslMode_SSL_MODE_DISABLE,
	}}))
	if err != nil {
		t.Fatal(err)
	}
	id := res.Msg.Connection.Id
	for range 200 {
		got, err := conns.GetConnection(ctx, connect.NewRequest(&glintv1.GetConnectionRequest{Id: id}))
		if err != nil {
			t.Fatal(err)
		}
		if got.Msg.Connection.SyncState == glintv1.SyncState_SYNC_STATE_SUCCEEDED {
			return conns, id
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("the schema didn't sync")
	return nil, ""
}

// claims are what the provider puts in an access token for the person who is
// signed in.
func (m *mcpApp) claims(scope string) map[string]any {
	return map[string]any{
		"iss": m.provider.url, "sub": "subject-1", "aud": []string{m.mcpURL + "/mcp"},
		"exp": time.Now().Add(time.Hour).Unix(), "scope": scope, "client_id": "https://ai.example/client.json",
	}
}

// bearer sends an access token with each request.
type bearer string

func (b bearer) RoundTrip(req *http.Request) (*http.Response, error) {
	req = req.Clone(req.Context())
	req.Header.Set("Authorization", "Bearer "+string(b))
	return http.DefaultTransport.RoundTrip(req)
}

// connectAI connects the official MCP client with a token of this scope.
func (m *mcpApp) connectAI(t *testing.T, scope string) *mcp.ClientSession {
	t.Helper()
	return m.connectAs(t, "subject-1", scope)
}

func (m *mcpApp) connectAs(t *testing.T, subject, scope string) *mcp.ClientSession {
	t.Helper()
	claims := m.claims(scope)
	claims["sub"] = subject
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := client.Connect(t.Context(), &mcp.StreamableClientTransport{
		Endpoint: m.mcpURL + "/mcp", HTTPClient: &http.Client{Transport: bearer(m.provider.sign(claims))},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { session.Close() })
	return session
}

// use calls a tool and returns its text.
func use(t *testing.T, session *mcp.ClientSession, name string, arguments map[string]any) (string, bool) {
	t.Helper()
	res, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: arguments})
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return res.Content[0].(*mcp.TextContent).Text, res.IsError
}

// ask is use for a call that should work, with its answer read as JSON.
func ask(t *testing.T, session *mcp.ClientSession, name string, arguments map[string]any) map[string]any {
	t.Helper()
	text, failed := use(t, session, name, arguments)
	if failed {
		t.Fatalf("%s failed: %s", name, text)
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(text), &out); err != nil {
		t.Fatalf("%s: %v in %s", name, err, text)
	}
	return out
}

func toolNames(t *testing.T, session *mcp.ClientSession) []string {
	t.Helper()
	var names []string
	for tool, err := range session.Tools(t.Context(), nil) {
		if err != nil {
			t.Fatal(err)
		}
		names = append(names, tool.Name)
	}
	return names
}

func TestAIAppBuildsAChart(t *testing.T) {
	m := newMCPApp(t)
	ai := m.connectAI(t, "read change")

	user := ask(t, ai, "get_current_user", nil)["user"].(map[string]any)
	if user["email"] != "tess@example.com" {
		t.Errorf("acting as %v", user)
	}

	// Look around.
	if got := ask(t, ai, "list_connections", nil)["connections"].([]any); len(got) != 1 || got[0].(map[string]any)["name"] != "Shop" {
		t.Fatalf("got connections %v", got)
	}
	names := ask(t, ai, "get_schema", map[string]any{"connection_id": m.connectionID, "names_only": true})["tables"].([]any)
	if len(names) != 2 || names[0].(map[string]any)["columns"] != nil {
		t.Errorf("got %v", names)
	}
	tables := ask(t, ai, "get_schema", map[string]any{"connection_id": m.connectionID, "tables": []string{"public.orders"}})["tables"].([]any)
	if len(tables) != 1 || len(tables[0].(map[string]any)["columns"].([]any)) != 3 {
		t.Errorf("got %v", tables)
	}

	// Query, with NULL and exact numbers intact.
	sql := "SELECT region, total FROM orders ORDER BY id"
	text, _ := use(t, ai, "run_query", map[string]any{"connection_id": m.connectionID, "sql": sql})
	if want := `"rows":[["North","10.50"],[null,"4"]]`; !strings.Contains(text, want) {
		t.Errorf("got %s, want %s", text, want)
	}
	if text, failed := use(t, ai, "run_query", map[string]any{"connection_id": m.connectionID, "sql": "SELECT nope FROM orders"}); !failed || !strings.Contains(text, "nope") {
		t.Errorf("got %v %s", failed, text)
	}
	if text, failed := use(t, ai, "run_query", map[string]any{"connection_id": m.connectionID, "sql": "DELETE FROM orders"}); !failed {
		t.Errorf("a write went through: %s", text)
	}

	// Save a chart in the person's own folder, and run it.
	var folder string
	for _, f := range ask(t, ai, "list_folders", nil)["folders"].([]any) {
		if f := f.(map[string]any); f["my_folder"] == true {
			folder = f["id"].(string)
		}
	}
	input := map[string]any{
		"name": "Orders", "connection_id": m.connectionID, "sql": sql,
		"config": map[string]any{"version": 1, "type": "pie", "slices": map[string]any{"column": "region"}, "value": map[string]any{"column": "total"}},
	}
	chart := ask(t, ai, "create_chart", map[string]any{"folder_id": folder, "input": input})["chart"].(map[string]any)
	if chart["config"].(map[string]any)["type"] != "pie" {
		t.Errorf("got config %v", chart["config"])
	}
	input["name"] = "Orders by region"
	chart = ask(t, ai, "update_chart", map[string]any{"id": chart["id"], "version": chart["version"], "input": input})["chart"].(map[string]any)
	if chart["name"] != "Orders by region" {
		t.Errorf("got %v", chart)
	}
	if got := ask(t, ai, "run_chart", map[string]any{"chart_id": chart["id"]})["result"].(map[string]any); got["row_count"] != 2.0 {
		t.Errorf("got %v", got)
	}
	if text, failed := use(t, ai, "create_chart", map[string]any{"folder_id": folder, "input": map[string]any{"config": map[string]any{"type": "pie"}}}); !failed {
		t.Errorf("a broken config was saved: %s", text)
	}
	if schema := ask(t, ai, "get_chart_config_schema", map[string]any{"type": "pie"}); schema["properties"] == nil {
		t.Errorf("got %v", schema)
	}
}

// An AI app is told to ask Glint what values say, and gets the numbers behind it.
func TestAIAppAnalyzesAChart(t *testing.T) {
	m := newMCPApp(t)
	ai := m.connectAI(t, "read change")
	var folder string
	for _, f := range ask(t, ai, "list_folders", nil)["folders"].([]any) {
		if f := f.(map[string]any); f["my_folder"] == true {
			folder = f["id"].(string)
		}
	}
	// 90 days up to now, a little uneven, with half as much in the last 7 whole
	// ones. Today isn't over.
	const sql = `SELECT current_date - i AS day,
			round((1000 + 80 * sin(i * i)) * CASE WHEN i BETWEEN 1 AND 7 THEN 0.5 ELSE 1 END) AS sales
		FROM generate_series(0, 90) AS i ORDER BY 1`
	chart := ask(t, ai, "create_chart", map[string]any{"folder_id": folder, "input": map[string]any{
		"name": "Sales", "connection_id": m.connectionID, "sql": sql,
		"config": map[string]any{
			"version": 1, "type": "series", "x": map[string]any{"column": "day"},
			"series": []any{map[string]any{"type": "line", "column": "sales"}},
		},
	}})["chart"].(map[string]any)

	// An app that can only read has it too.
	reader := m.connectAI(t, "read")
	for tool, err := range reader.Tools(t.Context(), nil) {
		if err != nil {
			t.Fatal(err)
		}
		if tool.Name == "run_chart" && !strings.Contains(tool.Description, "use analyze_chart") {
			t.Errorf("run_chart doesn't point to analyze_chart: %s", tool.Description)
		}
		if tool.Name == "analyze_chart" && !strings.Contains(tool.Description, "instead of working them out from rows") {
			t.Errorf("analyze_chart doesn't say when to use it: %s", tool.Description)
		}
	}
	if told := reader.InitializeResult().Instructions; !strings.Contains(told, "use analyze_chart") {
		t.Errorf("apps aren't told to use it: %s", told)
	}

	got := ask(t, reader, "analyze_chart", map[string]any{"chart_id": chart["id"], "confidence_percent": 99})["analysis"].(map[string]any)
	latest, _ := got["latest_period"].(map[string]any)
	if got["confidence_percent"] != 99.0 || latest["comparison"] != "COMPARISON_LOWER_THAN_EXPECTED" ||
		latest["values"] != 7.0 || latest["average"].(float64) >= latest["expected_low"].(float64) {
		t.Errorf("got %v", got)
	}
	today := false
	for _, note := range got["notes"].([]any) {
		today = today || note.(map[string]any)["kind"] == "ANALYSIS_NOTE_KIND_UNFINISHED_DATE_LEFT_OUT"
	}
	if !today {
		t.Errorf("today isn't said to be left out: %v", got["notes"])
	}
	if text, failed := use(t, reader, "analyze_chart", map[string]any{"chart_id": chart["id"], "confidence_percent": 50}); !failed || !strings.Contains(text, "90, 95, or 99") {
		t.Errorf("got %v %s", failed, text)
	}
}

func TestAIAppWritesTextOnADashboard(t *testing.T) {
	m := newMCPApp(t)
	ai := m.connectAI(t, "read change")
	var folder string
	for _, f := range ask(t, ai, "list_folders", nil)["folders"].([]any) {
		if f := f.(map[string]any); f["my_folder"] == true {
			folder = f["id"].(string)
		}
	}
	const markdown = "# Orders\n\n- by **region**"
	created := ask(t, ai, "create_dashboard", map[string]any{"folder_id": folder, "input": map[string]any{
		"name":  "Orders",
		"texts": []any{map[string]any{"markdown": markdown, "place": map[string]any{"column": 0, "row": 0, "width": 32, "height": 4}}},
	}})["dashboard"].(map[string]any)
	got := ask(t, ai, "get_dashboard", map[string]any{"id": created["id"]})["dashboard"].(map[string]any)
	texts, _ := got["texts"].([]any)
	if len(texts) != 1 || texts[0].(map[string]any)["markdown"] != markdown {
		t.Errorf("got %v", got)
	}
}

func TestReadOnlyAppsHaveNoToolsThatChangeThings(t *testing.T) {
	m := newMCPApp(t)
	reader, changer := m.connectAI(t, "read"), m.connectAI(t, "read change")
	names := toolNames(t, reader)
	if !slices.Contains(names, "run_query") || slices.Contains(names, "create_chart") || slices.Contains(names, "sync_schema") {
		t.Errorf("a read-only app has %v", names)
	}
	if !slices.Contains(toolNames(t, changer), "delete_dashboard") {
		t.Error("an app that can make changes should have delete_dashboard")
	}
	if _, err := reader.CallTool(t.Context(), &mcp.CallToolParams{Name: "create_folder", Arguments: map[string]any{"name": "Mine"}}); err == nil {
		t.Error("a read-only app made a folder")
	}
}

func TestAIAppsCanAddConnectionsButNotChangeThem(t *testing.T) {
	m := newMCPApp(t)
	reader, changer := m.connectAI(t, "read"), m.connectAI(t, "read change")
	names := toolNames(t, changer)
	for _, name := range []string{"update_connection", "delete_connection", "test_connection"} {
		if slices.Contains(names, name) {
			t.Errorf("AI apps have %s", name)
		}
		if _, err := changer.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: map[string]any{"id": m.connectionID}}); err == nil {
			t.Errorf("%s ran", name)
		}
	}
	if slices.Contains(toolNames(t, reader), "create_connection") {
		t.Error("a read-only app can add connections")
	}

	u, _ := url.Parse(testdb.NewSource(t))
	port, _ := strconv.Atoi(u.Port())
	password, _ := u.User.Password()
	text, failed := use(t, changer, "create_connection", map[string]any{"input": map[string]any{
		"name": "Second", "host": u.Hostname(), "port": port, "database": strings.TrimPrefix(u.Path, "/"),
		"username": u.User.Username(), "password": password, "ssl_mode": "SSL_MODE_DISABLE",
	}})
	if failed || !strings.Contains(text, `"Second"`) || strings.Contains(text, "password") {
		t.Errorf("got %v %s", failed, text)
	}
	if n := m.count(t, "connections"); n != 2 {
		t.Errorf("there are %d connections", n)
	}
}

func TestAIAppsCanUseBigQuery(t *testing.T) {
	m := newMCPApp(t)
	shop := bigquerytest.Shop()
	google := httptest.NewServer(shop)
	t.Cleanup(google.Close)
	m.conns.Store.BigQueryTestURL = google.URL
	changer := m.connectAI(t, "read change")
	made := ask(t, changer, "create_connection", map[string]any{"input": map[string]any{
		"name": "Warehouse", "kind": "CONNECTION_KIND_BIGQUERY", "bigquery": map[string]any{"service_account_key": shop.Key()},
	}})
	connection := made["connection"].(map[string]any)
	text, failed := use(t, changer, "run_query", map[string]any{
		"connection_id": connection["id"], "sql": "SELECT status, COUNT(*) AS orders FROM shop.orders GROUP BY status",
	})
	if failed || !strings.Contains(text, "refunded") {
		t.Errorf("got %v %s", failed, text)
	}
	if list, _ := use(t, changer, "list_connections", nil); strings.Contains(list, "PRIVATE KEY") || !strings.Contains(list, bigquerytest.Email) {
		t.Errorf("the connections are %s", list)
	}
}

// status is what the MCP endpoint answers a request with this token.
func (m *mcpApp) status(t *testing.T, token string) int {
	t.Helper()
	req, _ := http.NewRequest("POST", m.mcpURL+"/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized && !strings.Contains(res.Header.Get("WWW-Authenticate"), "resource_metadata=") {
		t.Error("a refusal should say where to get access")
	}
	if res.StatusCode >= 400 && !strings.Contains(res.Header.Get("WWW-Authenticate"), `scope="read change"`) {
		t.Errorf("a refusal should name every permission: %s", res.Header.Get("WWW-Authenticate"))
	}
	return res.StatusCode
}

func TestMCPNeedsAnAccessToken(t *testing.T) {
	m := newMCPApp(t)
	with := func(name string, value any) string {
		claims := m.claims("read change")
		claims[name] = value
		return m.provider.sign(claims)
	}
	base, _ := url.Parse(m.url)
	otherKey := newFakeProvider(t)
	tests := map[string]struct {
		token string
		want  int
	}{
		"valid":                  {m.provider.sign(m.claims("read")), http.StatusOK},
		"none":                   {"", http.StatusUnauthorized},
		"made up":                {"abc", http.StatusUnauthorized},
		"a website session":      {m.person.Jar.Cookies(base)[0].Value, http.StatusUnauthorized},
		"expired":                {with("exp", time.Now().Add(-time.Minute).Unix()), http.StatusUnauthorized},
		"for signing in":         {with("aud", "glint"), http.StatusUnauthorized},
		"for another server":     {with("aud", "https://other.example/mcp"), http.StatusUnauthorized},
		"from another provider":  {with("iss", "https://evil.example"), http.StatusUnauthorized},
		"signed by someone else": {otherKey.sign(m.claims("read")), http.StatusUnauthorized},
		"without the read scope": {with("scope", "openid"), http.StatusForbidden},
	}
	for name, tt := range tests {
		if got := m.status(t, tt.token); got != tt.want {
			t.Errorf("%s: got %d, want %d", name, got, tt.want)
		}
	}

	// An access token is no use on the website's API, which isn't on the MCP port.
	req, _ := http.NewRequest("POST", m.url+glintv1connect.ConnectionServiceListConnectionsProcedure, strings.NewReader("{}"))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+m.provider.sign(m.claims("read change")))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Errorf("the API got %d", res.StatusCode)
	}
	res, err = http.Post(m.mcpURL+glintv1connect.ConnectionServiceListConnectionsProcedure, "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusNotFound {
		t.Errorf("the API got %d on the MCP port", res.StatusCode)
	}
}

func TestMCPSaysWhoGivesAccess(t *testing.T) {
	m := newMCPApp(t)
	_, body := get(t, m.mcpURL+"/.well-known/oauth-protected-resource/mcp")
	for _, want := range []string{`"resource":"` + m.mcpURL + `/mcp"`, `"authorization_servers":["` + m.provider.url + `"]`} {
		if !strings.Contains(body, want) {
			t.Errorf("got %s, want %s", body, want)
		}
	}
}

// The provider gives apps tokens for anyone with an account. Only signing in on
// the website checks who may use Glint.
func TestAIAppsActOnlyForPeopleWhoSignedInRecently(t *testing.T) {
	m := newMCPApp(t)
	ai := m.connectAI(t, "read change")
	ask(t, ai, "list_connections", nil)
	if _, err := m.pool.Exec(t.Context(), `UPDATE users SET last_sign_in_at = now() - interval '31 days'`); err != nil {
		t.Fatal(err)
	}
	if text, failed := use(t, ai, "list_connections", nil); !failed || !strings.Contains(text, "sign in on Glint's website") {
		t.Errorf("someone who hasn't signed in lately got %s", text)
	}
	m.signIn(t, m.person)
	ask(t, ai, "list_connections", nil)
	if _, err := m.pool.Exec(t.Context(), `UPDATE users SET subject = 'someone-else'`); err != nil {
		t.Fatal(err)
	}
	if text, failed := use(t, ai, "list_connections", nil); !failed {
		t.Errorf("someone unknown got %s", text)
	}
}

// Apps ask for what the refusal names, or else for everything the metadata
// lists. Naming only "read" there would leave them unable to make changes.
func TestAppsAskForEveryPermission(t *testing.T) {
	m := newMCPApp(t)
	var asked string
	handler, err := sdkauth.NewAuthorizationCodeHandler(&sdkauth.AuthorizationCodeHandlerConfig{
		PreregisteredClient: &oauthex.ClientCredentials{ClientID: "glint-mcp"},
		RedirectURL:         "http://localhost/callback",
		AuthorizationCodeFetcher: func(_ context.Context, args *sdkauth.AuthorizationArgs) (*sdkauth.AuthorizationResult, error) {
			u, err := url.Parse(args.URL)
			if err != nil {
				return nil, err
			}
			asked = u.Query().Get("scope")
			return nil, errors.New("stop here")
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	_, err = client.Connect(t.Context(), &mcp.StreamableClientTransport{Endpoint: m.mcpURL + "/mcp", OAuthHandler: handler}, nil)
	// In any order.
	if got := strings.Fields(asked); len(got) != 2 || !slices.Contains(got, "read") || !slices.Contains(got, "change") {
		t.Errorf("the app asked for %q, want both permissions (%v)", asked, err)
	}
}

func TestWebsiteSaysHowToConnectAnApp(t *testing.T) {
	m := newMCPApp(t)
	res, err := glintv1connect.NewAppServiceClient(m.person, m.url).GetAppSetup(t.Context(), connect.NewRequest(&glintv1.GetAppSetupRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	if res.Msg.McpUrl != m.mcpURL+"/mcp" || !res.Msg.Enabled || res.Msg.ClientId != "glint-mcp" {
		t.Errorf("setup = %v", res.Msg)
	}
	_, err = glintv1connect.NewAppServiceClient(http.DefaultClient, m.url).GetAppSetup(t.Context(), connect.NewRequest(&glintv1.GetAppSetupRequest{}))
	if connect.CodeOf(err) != connect.CodeUnauthenticated {
		t.Errorf("without a session: %v", err)
	}
}

func (m *mcpApp) exec(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := m.pool.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

// refusedTool fails unless Glint refuses the call.
func refusedTool(t *testing.T, session *mcp.ClientSession, name string, arguments map[string]any) {
	t.Helper()
	if text, failed := use(t, session, name, arguments); !failed {
		t.Errorf("%s went through: %s", name, text)
	}
}

// Each app has the access of the person who connected it, as it is now.
func TestAppsHaveTheAccessOfTheirPerson(t *testing.T) {
	m := newMCPApp(t)
	// Tess is an Admin. Ben is an Editor who hasn't been granted anything.
	tess := m.connectAI(t, "read change")
	benID, err := auth.NewStore(m.pool).AddUser(t.Context(),
		auth.Identity{Provider: "pocketid", Subject: "subject-2", Email: "ben@example.com", Name: "Ben"}, auth.RoleEditor)
	if err != nil {
		t.Fatal(err)
	}
	ben := m.connectAs(t, "subject-2", "read change")
	if got := ask(t, ben, "get_current_user", nil)["user"].(map[string]any)["email"]; got != "ben@example.com" {
		t.Fatalf("Ben's app acts as %v", got)
	}

	folder := ask(t, tess, "create_folder", map[string]any{"name": "Finance"})["folder"].(map[string]any)["id"].(string)
	input := map[string]any{
		"name": "Orders", "connection_id": m.connectionID, "sql": "SELECT region, total FROM orders",
		"config": map[string]any{"version": 1, "type": "pie", "slices": map[string]any{"column": "region"}, "value": map[string]any{"column": "total"}},
	}
	chart := ask(t, tess, "create_chart", map[string]any{"folder_id": folder, "input": input})["chart"].(map[string]any)["id"].(string)
	getChart, runChart := map[string]any{"id": chart}, map[string]any{"chart_id": chart}
	query := map[string]any{"connection_id": m.connectionID, "sql": "SELECT 1"}
	schema := map[string]any{"connection_id": m.connectionID}

	refusedTool(t, ben, "get_chart", getChart)
	refusedTool(t, ben, "run_chart", runChart)
	refusedTool(t, ben, "delete_chart", getChart)
	refusedTool(t, ben, "run_query", query)
	refusedTool(t, ben, "get_schema", schema)
	refusedTool(t, ben, "create_connection", map[string]any{"input": map[string]any{"name": "Mine"}})
	refusedTool(t, ben, "get_connection", map[string]any{"id": m.connectionID})
	if got := ask(t, ben, "list_connections", nil)["connections"]; len(got.([]any)) != 0 {
		t.Errorf("Ben's app sees connections %v", got)
	}
	if text, _ := use(t, ben, "list_folders", nil); strings.Contains(text, "Finance") {
		t.Errorf("Ben's app sees %s", text)
	}

	// What he's granted counts at once, in an app that is already connected.
	m.exec(t, `INSERT INTO folder_grants (folder_id, user_id, level) VALUES ($1, $2, $3)`, folder, benID, testdb.Viewer)
	m.exec(t, `INSERT INTO connection_grants (connection_id, user_id) VALUES ($1, $2)`, m.connectionID, benID)
	ask(t, ben, "get_chart", getChart)
	ask(t, ben, "run_query", query)
	ask(t, ben, "get_schema", schema)
	refusedTool(t, ben, "delete_chart", getChart)

	// So does a lower role: Viewers run charts, but never see or write SQL.
	m.exec(t, `UPDATE users SET role = 'viewer' WHERE id = $1`, benID)
	refusedTool(t, ben, "run_query", query)
	refusedTool(t, ben, "get_schema", schema)
	refusedTool(t, ben, "create_folder", map[string]any{"name": "Mine"})
	ask(t, ben, "run_chart", runChart)
	if got := ask(t, ben, "get_chart", getChart)["chart"].(map[string]any)["sql"]; got != nil {
		t.Errorf("a Viewer's app got the SQL %v", got)
	}

	m.exec(t, `UPDATE users SET deactivated_at = now() WHERE id = $1`, benID)
	refusedTool(t, ben, "get_current_user", nil)
	refusedTool(t, ben, "run_chart", runChart)
}

func TestTurningAIAppsOffStopsThoseConnected(t *testing.T) {
	m := newMCPApp(t)
	ai := m.connectAI(t, "read change")
	ask(t, ai, "list_folders", nil)

	admin := glintv1connect.NewSettingsServiceClient(m.person, m.url)
	turn := func(on bool) error {
		_, err := admin.UpdateAiSettings(t.Context(), connect.NewRequest(&glintv1.UpdateAiSettingsRequest{Settings: &glintv1.AiSettings{McpEnabled: on}}))
		return err
	}
	if err := turn(false); err != nil {
		t.Fatal(err)
	}
	if _, err := ai.CallTool(t.Context(), &mcp.CallToolParams{Name: "list_folders"}); err == nil {
		t.Error("a connected app still works")
	}
	for _, path := range []string{"/mcp", "/.well-known/oauth-protected-resource/mcp"} {
		if code, _ := get(t, m.mcpURL+path); code != http.StatusForbidden {
			t.Errorf("%s: got %d", path, code)
		}
	}
	setup, err := glintv1connect.NewAppServiceClient(m.person, m.url).GetAppSetup(t.Context(), connect.NewRequest(&glintv1.GetAppSetupRequest{}))
	if err != nil || setup.Msg.Enabled {
		t.Errorf("setup = %v, %v", setup, err)
	}

	// The same token works again once it's back on.
	if err := turn(true); err != nil {
		t.Fatal(err)
	}
	ask(t, m.connectAI(t, "read"), "list_folders", nil)

	m.exec(t, `UPDATE users SET role = 'editor'`)
	wantCode(t, turn(false), connect.CodePermissionDenied)
}

func TestAIAppsAreOffUntilTurnedOn(t *testing.T) {
	pool, err := database.Open(t.Context(), testdb.New(t), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := database.Migrate(t.Context(), pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	if on, err := settings.NewStore(pool).MCPEnabled(t.Context()); err != nil || on {
		t.Errorf("got %v, %v", on, err)
	}
}
