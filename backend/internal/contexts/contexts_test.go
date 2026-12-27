package contexts_test

import (
	"context"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/access"
	"github.com/falsaffa/glint/backend/internal/audit/audittest"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/contexts"
	"github.com/falsaffa/glint/backend/internal/dashboards"
	"github.com/falsaffa/glint/backend/internal/database"
	"github.com/falsaffa/glint/backend/internal/documents"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/secret"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/bigquery"
	"github.com/falsaffa/glint/backend/internal/source/bigquery/bigquerytest"
	"github.com/falsaffa/glint/backend/internal/source/postgres"
	"github.com/falsaffa/glint/backend/internal/testdb"
	"github.com/falsaffa/glint/backend/migrations"
)

const (
	glossary   = glintv1.ContextType_CONTEXT_TYPE_GLOSSARY
	segment    = glintv1.ContextType_CONTEXT_TYPE_SEGMENT
	metric     = glintv1.ContextType_CONTEXT_TYPE_METRIC
	note       = glintv1.ContextType_CONTEXT_TYPE_NOTE
	preference = glintv1.ContextType_CONTEXT_TYPE_PREFERENCE
)

// fixture has two connections to one database: Production, which Ben can
// query, and Warehouse, which he can't. Vera is a Viewer.
type fixture struct {
	*contexts.Service
	t                     *testing.T
	pool                  *pgxpool.Pool
	source                *pgx.Conn
	database              postgres.Config
	ada, ben, vera        context.Context
	production, warehouse string
}

func newFixture(t *testing.T) *fixture {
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
	box, err := secret.NewBox("0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatal(err)
	}
	address := testdb.NewSource(t)
	conn, err := pgx.Connect(ctx, address)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(context.Background()) })
	conns := &connections.Service{
		Store: connections.NewStore(pool, box, nil), Limits: source.Limits{Duration: 5 * time.Second, Rows: 100, Bytes: 1 << 20},
	}
	site, _ := url.Parse("http://glint.test")
	log := audittest.Writer(t, pool)
	f := &fixture{Service: &contexts.Service{
		Store: contexts.NewStore(pool), Connections: conns, Charts: charts.NewStore(pool, log), Dashboards: dashboards.NewStore(pool, log),
		Documents: documents.NewStore(pool, log), BaseURL: site,
	}, t: t, pool: pool, source: conn}
	conns.Context = f.Service
	user := func(name string, role auth.Role) context.Context {
		id, err := auth.NewStore(pool).AddUser(ctx, auth.Identity{Issuer: "test", Subject: name, Email: name + "@example.com", Name: name}, role)
		if err != nil {
			t.Fatal(err)
		}
		return auth.WithUser(ctx, auth.User{ID: id, Name: name, Role: role})
	}
	f.ada, f.ben, f.vera = user("Ada", auth.RoleAdmin), user("Ben", auth.RoleEditor), user("Vera", auth.RoleViewer)

	f.exec(`
		CREATE TABLE companies (id int PRIMARY KEY, status text, trial_ends_at timestamptz);
		CREATE TABLE orders (id int PRIMARY KEY, company_id int, cents int, paid_on date);
		INSERT INTO companies VALUES (1, 'active', '2020-01-01'), (2, 'active', '2999-01-01'), (3, 'canceled', '2020-01-01');
		INSERT INTO orders VALUES (1, 1, 1000, '2026-01-05'), (2, 1, 500, '2026-02-05')`)
	u, _ := url.Parse(address)
	port, _ := strconv.Atoi(u.Port())
	password, _ := u.User.Password()
	f.database = postgres.Config{
		Host: u.Hostname(), Port: uint16(port), Database: strings.TrimPrefix(u.Path, "/"),
		Username: u.User.Username(), Password: password, SSLMode: "disable", MaxQueries: 8,
	}
	f.production, f.warehouse = f.connect("Production", f.database), f.connect("Warehouse", f.database)
	if err := conns.Store.SetGrants(ctx, f.production, []access.Principal{{UserID: auth.CurrentUser(f.ben).ID}}); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *fixture) exec(sql string) {
	f.t.Helper()
	if _, err := f.source.Exec(f.t.Context(), sql); err != nil {
		f.t.Fatal(err)
	}
}

// connect adds a connection and syncs its schema.
func (f *fixture) connect(name string, src source.Database) string {
	f.t.Helper()
	id := uuid.NewString()
	if err := f.Connections.Store.Create(f.t.Context(), id, connections.Details{Name: name, TimeZone: "UTC"}, src); err != nil {
		f.t.Fatal(err)
	}
	f.sync(id)
	return id
}

func (f *fixture) sync(id string) {
	f.t.Helper()
	ctx, store := f.t.Context(), f.Connections.Store
	if err := store.RequestSync(ctx, id); err != nil {
		f.t.Fatal(err)
	}
	conn, err := store.ClaimSync(ctx, id)
	if err != nil {
		f.t.Fatal(err)
	}
	schema, err := conn.Source.ReadSchema(ctx)
	if err != nil {
		f.t.Fatal(err)
	}
	if err := store.SaveSchema(ctx, id, schema); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) create(in *glintv1.ContextInput) (*glintv1.ContextEntry, error) {
	res, err := f.CreateContext(f.ada, connect.NewRequest(&glintv1.CreateContextRequest{Input: in}))
	if err != nil {
		return nil, err
	}
	return res.Msg.Entry, nil
}

func (f *fixture) mustCreate(in *glintv1.ContextInput) *glintv1.ContextEntry {
	f.t.Helper()
	e, err := f.create(in)
	if err != nil {
		f.t.Fatal(err)
	}
	return e
}

func (f *fixture) update(e *glintv1.ContextEntry, version int64, change func(*glintv1.ContextInput)) (*glintv1.ContextEntry, error) {
	in := proto.Clone(e.Entry).(*glintv1.ContextInput)
	change(in)
	res, err := f.UpdateContext(f.ada, connect.NewRequest(&glintv1.UpdateContextRequest{Id: e.Id, Version: version, Input: in, Reason: "Because"}))
	if err != nil {
		return nil, err
	}
	return res.Msg.Entry, nil
}

func (f *fixture) get(ctx context.Context, id string) *glintv1.ContextEntry {
	f.t.Helper()
	res, err := f.GetContext(ctx, connect.NewRequest(&glintv1.GetContextRequest{Ids: []string{id}}))
	if err != nil || len(res.Msg.Entries) != 1 {
		f.t.Fatalf("got %v, %v", res, err)
	}
	return res.Msg.Entries[0]
}

func (f *fixture) find(ctx context.Context, connectionID, word string) (names []string, notDefined bool) {
	f.t.Helper()
	res, err := f.FindContext(ctx, connect.NewRequest(&glintv1.FindContextRequest{ConnectionId: connectionID, Words: []string{word}}))
	if err != nil {
		f.t.Fatal(err)
	}
	for _, e := range res.Msg.Found[0].Entries {
		names = append(names, e.Name)
	}
	return names, res.Msg.Found[0].NotDefined
}

func (f *fixture) customer() *glintv1.ContextInput {
	return &glintv1.ContextInput{
		Type: segment, Name: "Customer", OtherNames: []string{"client"}, Meaning: "A company that pays us now.", ConnectionIds: []string{f.production},
		Segments: []*glintv1.ContextSegment{{ConnectionId: f.production, Table: "companies", Condition: "status = 'active' AND trial_ends_at < now()"}},
	}
}

func (f *fixture) sales(connectionID string) *glintv1.ContextInput {
	return &glintv1.ContextInput{
		Type: metric, Name: "Sales", Meaning: "Paid orders, in USD.", Everywhere: true,
		Charts: []*glintv1.ContextChart{{
			ConnectionId: connectionID, AddsUp: true,
			Query:  "SELECT date_trunc('month', paid_on) AS month, sum(cents) / 100.0 AS sales FROM orders GROUP BY 1",
			Config: `{"version": 1, "type": "series", "x": {"column": "month"}, "series": [{"column": "sales"}]}`,
		}},
	}
}

func word(name string, where ...string) *glintv1.ContextInput {
	return &glintv1.ContextInput{Type: glossary, Name: name, Meaning: "What " + name + " means.", Everywhere: len(where) == 0, ConnectionIds: where}
}

func wantCode(t *testing.T, err error, code connect.Code, says string) {
	t.Helper()
	if connect.CodeOf(err) != code || err == nil || !strings.Contains(err.Error(), says) {
		t.Errorf("got %v, want %s that says %q", err, code, says)
	}
}

func TestSavingEveryType(t *testing.T) {
	f := newFixture(t)
	saved := f.mustCreate(f.customer())
	if seg := saved.Entry.Segments[0]; seg.Table != "public.companies" || saved.Version != 1 || saved.UpdatedBy != "Ada" || len(saved.NeedsAttention) != 0 {
		t.Errorf("got %v", saved)
	}
	sales := f.mustCreate(f.sales(f.production))
	if chart := sales.Entry.Charts[0]; !chart.AddsUp || !strings.Contains(chart.Config, "month") {
		t.Errorf("got %v", chart)
	}
	about := f.mustCreate(&glintv1.ContextInput{
		Type: note, Name: "Cents", Meaning: "Amounts in orders are in cents.", ConnectionIds: []string{f.production},
		Tables: []*glintv1.ContextTable{{ConnectionId: f.production, Table: "orders"}, {ConnectionId: f.production, Table: "public.orders"}},
	})
	if len(about.Entry.Tables) != 1 || about.Entry.Tables[0].Table != "public.orders" {
		t.Errorf("got %v", about.Entry.Tables)
	}
	f.mustCreate(&glintv1.ContextInput{Type: preference, Name: "Bars", Meaning: "Bar charts, not line charts.", Everywhere: true})

	// ARR starts as a word, and becomes a metric for one connection only.
	arr := f.mustCreate(word("ARR"))
	changed, err := f.update(arr, 1, func(in *glintv1.ContextInput) { in.Type, in.Charts = metric, f.sales(f.production).Charts })
	if err != nil || !changed.Entry.Everywhere || changed.Version != 2 {
		t.Fatalf("got %v, %v", changed, err)
	}
	found, err := f.FindContext(f.ben, connect.NewRequest(&glintv1.FindContextRequest{ConnectionId: f.warehouse, Words: []string{"arr"}}))
	if err != nil {
		t.Fatal(err)
	}
	if e := found.Msg.Found[0].Entries[0]; e.Meaning != "What ARR means." || !slices.Equal(e.QueryConnectionIds, []string{f.production}) || found.Msg.Found[0].NotDefined {
		t.Errorf("got %v", found.Msg)
	}
	versions, err := f.ListContextVersions(f.ada, connect.NewRequest(&glintv1.ListContextVersionsRequest{Id: arr.Id}))
	if err != nil || len(versions.Msg.Versions) != 2 {
		t.Fatalf("got %v, %v", versions, err)
	}
	if latest, first := versions.Msg.Versions[0], versions.Msg.Versions[1]; latest.Reason != "Because" || latest.SavedBy != "Ada" || len(latest.Entry.Charts) != 1 || first.Entry.Type != glossary {
		t.Errorf("got %v", versions.Msg)
	}

	_, err = f.update(arr, 1, func(*glintv1.ContextInput) {})
	wantCode(t, err, connect.CodeAborted, "Someone else")
	if _, err := f.DeleteContext(f.ada, connect.NewRequest(&glintv1.DeleteContextRequest{Id: arr.Id})); err != nil {
		t.Fatal(err)
	}
	_, err = f.update(arr, 2, func(*glintv1.ContextInput) {})
	wantCode(t, err, connect.CodeNotFound, "any more")
}

func TestWhatIsRefused(t *testing.T) {
	f := newFixture(t)
	for name, tt := range map[string]struct {
		change func(in *glintv1.ContextInput)
		says   string
	}{
		"applies nowhere":       {func(in *glintv1.ContextInput) { in.ConnectionIds = nil }, "Choose where it applies"},
		"both":                  {func(in *glintv1.ContextInput) { in.Everywhere = true }, "not both"},
		"no name":               {func(in *glintv1.ContextInput) { in.Name = " " }, "Enter a name"},
		"no meaning":            {func(in *glintv1.ContextInput) { in.Meaning = " " }, "Write what it means"},
		"long meaning":          {func(in *glintv1.ContextInput) { in.Meaning = strings.Repeat("é", 1001) }, "1,000 characters"},
		"no type":               {func(in *glintv1.ContextInput) { in.Type = 0 }, "Choose a type"},
		"segment without SQL":   {func(in *glintv1.ContextInput) { in.Segments = nil }, "Add a condition"},
		"glossary with SQL":     {func(in *glintv1.ContextInput) { in.Type = glossary }, "Only a segment"},
		"SQL that doesn't run":  {func(in *glintv1.ContextInput) { in.Segments[0].Condition = "state = 'active'" }, `column "state" does not exist`},
		"more than a condition": {func(in *glintv1.ContextInput) { in.Segments[0].Condition = "true) UNION SELECT (1" }, "only a condition"},
		"no such table":         {func(in *glintv1.ContextInput) { in.Segments[0].Table = "firms" }, "no table named “firms” in Production"},
		"other connection":      {func(in *glintv1.ContextInput) { in.Segments[0].ConnectionId = f.warehouse }, "doesn't apply to"},
		"two for one":           {func(in *glintv1.ContextInput) { in.Segments = append(in.Segments, in.Segments[0]) }, "only one condition"},
	} {
		in := f.customer()
		tt.change(in)
		if _, err := f.create(in); connect.CodeOf(err) != connect.CodeInvalidArgument || !strings.Contains(err.Error(), tt.says) {
			t.Errorf("%s: got %v, want %q", name, err, tt.says)
		}
	}
	for name, tt := range map[string]struct {
		change func(c *glintv1.ContextChart)
		says   string
	}{
		"SQL that doesn't run": {func(c *glintv1.ContextChart) { c.Query = "SELECT nope FROM orders" }, `column "nope" does not exist`},
		"a change to the data": {func(c *glintv1.ContextChart) { c.Query = "DELETE FROM orders" }, "doesn't run"},
		"a missing column":     {func(c *glintv1.ContextChart) { c.Query = "SELECT 1 AS month" }, `names a column "sales"`},
	} {
		in := f.sales(f.production)
		tt.change(in.Charts[0])
		if _, err := f.create(in); connect.CodeOf(err) != connect.CodeInvalidArgument || !strings.Contains(err.Error(), tt.says) {
			t.Errorf("%s: got %v, want %q", name, err, tt.says)
		}
	}
	in := word("Region", uuid.NewString())
	_, err := f.create(in)
	wantCode(t, err, connect.CodeFailedPrecondition, "doesn't exist")
	var count int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM context_entries`).Scan(&count); err != nil || count != 0 {
		t.Errorf("%d were saved, %v", count, err)
	}
}

func TestAWordMeansOneThingInEachPlace(t *testing.T) {
	f := newFixture(t)
	customer := f.mustCreate(f.customer())
	_, err := f.create(word("CUSTOMER", f.production))
	wantCode(t, err, connect.CodeAlreadyExists, "“Customer” is defined already")
	_, err = f.create(word("Client", f.warehouse, f.production))
	wantCode(t, err, connect.CodeAlreadyExists, "“Client” is a name for “Customer”")
	_, err = f.create(word("client"))
	wantCode(t, err, connect.CodeAlreadyExists, "Customer")

	// Another connection can have its own, until one applies everywhere.
	f.mustCreate(word("Customer", f.warehouse))
	_, err = f.update(customer, 1, func(in *glintv1.ContextInput) { in.Everywhere, in.ConnectionIds = true, nil })
	wantCode(t, err, connect.CodeAlreadyExists, "Customer")
	// It keeps its own names, and notes and preferences don't define words.
	if _, err := f.update(customer, 1, func(in *glintv1.ContextInput) { in.OtherNames = []string{"Client", "client ", "customer"} }); err != nil {
		t.Error(err)
	}
	if e := f.get(f.ada, customer.Id); !slices.Equal(e.Entry.OtherNames, []string{"Client"}) {
		t.Errorf("got %q", e.Entry.OtherNames)
	}
	f.mustCreate(&glintv1.ContextInput{Type: note, Name: "Customer", Meaning: "Ask Grace about them.", Everywhere: true})
}

func TestAnAppGetsWhatApplies(t *testing.T) {
	f := newFixture(t)
	f.mustCreate(f.customer())
	f.mustCreate(word("Churn"))
	f.mustCreate(word("Region", f.warehouse))

	if names, notDefined := f.find(f.ben, f.production, "Customers"); !slices.Equal(names, []string{"Customer"}) || notDefined {
		t.Errorf("got %q, %t", names, notDefined)
	}
	if names, notDefined := f.find(f.ben, f.warehouse, "customer"); len(names) != 0 || !notDefined {
		t.Errorf("got %q, %t", names, notDefined)
	}
	// Close to a word isn't the word, so the app still says what it assumed.
	if names, notDefined := f.find(f.ben, "", "new customers"); !slices.Equal(names, []string{"Customer"}) || !notDefined {
		t.Errorf("got %q, %t", names, notDefined)
	}
	// Everywhere holds for a connection that's added later.
	later := f.connect("Support", f.database)
	if names, _ := f.find(f.ben, later, "churn"); !slices.Equal(names, []string{"Churn"}) {
		t.Errorf("got %q", names)
	}
	_, err := f.FindContext(f.ben, connect.NewRequest(&glintv1.FindContextRequest{ConnectionId: uuid.NewString(), Words: []string{"x"}}))
	wantCode(t, err, connect.CodeFailedPrecondition, "doesn't exist")
	_, err = f.FindContext(f.ben, connect.NewRequest(&glintv1.FindContextRequest{Words: slices.Repeat([]string{"x"}, 11)}))
	wantCode(t, err, connect.CodeInvalidArgument, "at most 10")
}

func TestSQLIsForThoseWhoCanQuery(t *testing.T) {
	f := newFixture(t)
	in := f.customer()
	in.Everywhere, in.ConnectionIds = true, nil
	in.Segments = append(in.Segments, &glintv1.ContextSegment{ConnectionId: f.warehouse, Table: "companies", Condition: "status = 'secret'"})
	id := f.mustCreate(in).Id

	for name, tt := range map[string]struct {
		ctx      context.Context
		segments int
	}{"Ada": {f.ada, 2}, "Ben": {f.ben, 1}, "Vera": {f.vera, 0}} {
		e := f.get(tt.ctx, id)
		if len(e.Entry.Segments) != tt.segments || e.MoreHidden != (tt.segments < 2) || e.Entry.Meaning == "" {
			t.Errorf("%s gets %v", name, e)
		}
		versions, err := f.ListContextVersions(tt.ctx, connect.NewRequest(&glintv1.ListContextVersionsRequest{Id: id}))
		if err != nil || len(versions.Msg.Versions[0].Entry.Segments) != tt.segments {
			t.Errorf("%s gets the versions %v, %v", name, versions, err)
		}
	}
	list, err := f.ListContext(f.vera, connect.NewRequest(&glintv1.ListContextRequest{}))
	if err != nil || len(list.Msg.Entries) != 1 || strings.Contains(list.Msg.String(), "secret") {
		t.Errorf("Vera lists %v, %v", list, err)
	}
	if names := list.Msg.Connections; len(names) != 2 || names[0].Name != "Production" {
		t.Errorf("got %v", names)
	}

	count := func(ctx context.Context, connectionID, condition string) (*glintv1.CountSegmentResponse, error) {
		res, err := f.CountSegment(ctx, connect.NewRequest(&glintv1.CountSegmentRequest{
			Segment: &glintv1.ContextSegment{ConnectionId: connectionID, Table: "public.companies", Condition: condition},
		}))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}
	if got, err := count(f.ben, f.production, "status = 'active' AND trial_ends_at < now() -- paying"); err != nil || got.Matching != 1 || got.Total != 3 {
		t.Errorf("got %v, %v", got, err)
	}
	_, err = count(f.ben, f.warehouse, "true")
	wantCode(t, err, connect.CodePermissionDenied, "can't query")
	_, err = count(f.vera, f.production, "true")
	wantCode(t, err, connect.CodePermissionDenied, "Viewers")
	_, err = count(f.ben, f.production, "true) THEN 1 END), (SELECT 5), count(CASE WHEN (true")
	wantCode(t, err, connect.CodeInvalidArgument, "")
}

func TestOnlyAdminsChangeTheOrganizations(t *testing.T) {
	f := newFixture(t)
	e := f.mustCreate(word("Churn"))
	for _, ctx := range []context.Context{f.ben, f.vera} {
		_, err := f.CreateContext(ctx, connect.NewRequest(&glintv1.CreateContextRequest{Input: word("Region")}))
		wantCode(t, err, connect.CodePermissionDenied, "Only admins")
		_, err = f.UpdateContext(ctx, connect.NewRequest(&glintv1.UpdateContextRequest{Id: e.Id, Version: 1, Input: e.Entry}))
		wantCode(t, err, connect.CodePermissionDenied, "Only admins")
		_, err = f.DeleteContext(ctx, connect.NewRequest(&glintv1.DeleteContextRequest{Id: e.Id}))
		wantCode(t, err, connect.CodePermissionDenied, "Only admins")
	}
}

// What AI apps get along with connections, schemas, and results.
func TestContextComesWithWhatAppsAskFor(t *testing.T) {
	f := newFixture(t)
	f.mustCreate(f.customer())
	f.mustCreate(f.sales(f.production))
	f.mustCreate(word("Region", f.warehouse))
	f.mustCreate(&glintv1.ContextInput{Type: preference, Name: "Bars", Meaning: "Bar charts.", Everywhere: true})
	f.mustCreate(&glintv1.ContextInput{Type: note, Name: "Fiscal year", Meaning: "It starts in February.", Everywhere: true})
	f.mustCreate(&glintv1.ContextInput{
		Type: note, Name: "Cents", Meaning: "Amounts are in cents.", ConnectionIds: []string{f.production},
		Tables: []*glintv1.ContextTable{{ConnectionId: f.production, Table: "orders"}},
	})
	app := auth.WithApp(f.ben, "Claude")

	listed, err := f.Connections.ListConnections(app, connect.NewRequest(&glintv1.ListConnectionsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	got := listed.Msg.Context
	var names []string
	for _, d := range got.Definitions {
		names = append(names, d.Name)
	}
	// Region applies only where Ben can't query.
	if !slices.Equal(names, []string{"Customer", "Sales"}) || len(got.Notes) != 1 || got.Notes[0].Name != "Fiscal year" || len(got.Preferences) != 1 {
		t.Errorf("got %v", got)
	}

	schema := func(ctx context.Context, req *glintv1.GetSchemaRequest) []string {
		req.ConnectionId = f.production
		res, err := f.Connections.GetSchema(ctx, connect.NewRequest(req))
		if err != nil {
			t.Fatal(err)
		}
		return describe(res.Msg.Context)
	}
	if got := schema(app, &glintv1.GetSchemaRequest{}); !slices.Equal(got, []string{"Customer", "Cents"}) {
		t.Errorf("got %q", got)
	}
	if got := schema(app, &glintv1.GetSchemaRequest{Tables: []string{"orders"}}); !slices.Equal(got, []string{"Cents"}) {
		t.Errorf("got %q", got)
	}
	if got := schema(app, &glintv1.GetSchemaRequest{NamesOnly: true}); len(got) != 0 {
		t.Errorf("got %q", got)
	}

	run := func(ctx context.Context, connectionID, sql string) []string {
		res, err := f.Connections.RunQuery(ctx, connect.NewRequest(&glintv1.RunQueryRequest{ConnectionId: connectionID, Query: sql}))
		if err != nil || res.Msg.GetError() != nil {
			t.Fatalf("%s: %v, %v", sql, err, res)
		}
		return describe(res.Msg.Context)
	}
	for sql, want := range map[string][]string{
		"SELECT count(*) FROM companies": {"Customer, not found"},
		"SELECT count(*) FROM companies c WHERE now() > c.trial_ends_at AND c.status='active'": {"Customer"},
		"SELECT sum(cents) FROM orders": {"Sales", "Cents"},
		"SELECT sum(o.cents) FROM orders o JOIN companies c ON c.id = o.company_id AND status = 'x'": {"Customer, not found", "Sales", "Cents"},
		"SELECT 1": nil,
	} {
		if got := run(app, f.production, sql); !slices.Equal(got, want) {
			t.Errorf("%s: got %q, want %q", sql, got, want)
		}
	}
	// People who write SQL on the website get the same.
	if got := run(f.ben, f.production, "SELECT count(*) FROM companies"); !slices.Equal(got, []string{"Customer, not found"}) {
		t.Errorf("got %q", got)
	}
	if got := run(auth.WithApp(f.ada, "Claude"), f.warehouse, "SELECT count(*) FROM companies"); got != nil {
		t.Errorf("got %q for another connection", got)
	}
	if listed, err = f.Connections.ListConnections(f.ben, connect.NewRequest(&glintv1.ListConnectionsRequest{})); err != nil || listed.Msg.Context != nil {
		t.Errorf("got %v, %v", listed, err)
	}
}

func describe(list []*glintv1.ContextForTable) []string {
	var out []string
	for _, c := range list {
		text := c.Name
		if c.ConditionNotFound {
			text += ", not found"
		}
		out = append(out, text)
	}
	return out
}

func TestAttention(t *testing.T) {
	f := newFixture(t)
	customer := f.customer()
	customer.ConnectionIds = []string{f.production, f.warehouse}
	id, sales := f.mustCreate(customer).Id, f.mustCreate(f.sales(f.production)).Id

	// Whoever deletes the connection is told of the metric's chart too.
	if n, err := charts.NewStore(f.pool, nil).Count(t.Context(), f.production); err != nil || n != 1 {
		t.Errorf("%d charts use Production, %v", n, err)
	}

	f.exec(`ALTER TABLE companies RENAME TO firms`)
	f.sync(f.production)
	gone := f.get(f.ben, id)
	if len(gone.NeedsAttention) != 1 || gone.NeedsAttention[0] != "The table public.companies isn't in Production any more." {
		t.Errorf("got %q", gone.NeedsAttention)
	}
	// Tables are only for those who can query them.
	if e := f.get(f.vera, id); len(e.NeedsAttention) != 0 {
		t.Errorf("Vera gets %q", e.NeedsAttention)
	}
	// Its meaning can still be corrected.
	if _, err := f.update(gone, 1, func(in *glintv1.ContextInput) { in.Meaning = "Pays us." }); err != nil {
		t.Error(err)
	}

	// The SQL outlives the connection, and an entry never spreads by itself.
	if err := f.Connections.Store.Delete(t.Context(), f.production); err != nil {
		t.Fatal(err)
	}
	e := f.get(f.ada, id)
	if e.Entry.Everywhere || !slices.Equal(e.Entry.ConnectionIds, []string{f.warehouse}) || len(e.Entry.Segments) != 1 || e.Entry.Segments[0].ConnectionId != "" ||
		len(e.NeedsAttention) != 1 || !strings.Contains(e.NeedsAttention[0], "connection was deleted") {
		t.Errorf("got %v", e)
	}
	_, err := f.update(e, 2, func(*glintv1.ContextInput) {})
	wantCode(t, err, connect.CodeInvalidArgument, "Choose a connection for each condition")
	if e := f.get(f.ada, sales); !e.Entry.Everywhere || len(e.Entry.Charts) != 1 || len(e.NeedsAttention) != 1 {
		t.Errorf("got %v", e)
	}
	if err := f.Connections.Store.Delete(t.Context(), f.warehouse); err != nil {
		t.Fatal(err)
	}
	if e := f.get(f.ada, id); !strings.Contains(strings.Join(e.NeedsAttention, " "), "applies nowhere") {
		t.Errorf("got %q", e.NeedsAttention)
	}
}

func TestBigQuery(t *testing.T) {
	f := newFixture(t)
	shop := bigquerytest.Shop()
	google := httptest.NewServer(shop)
	t.Cleanup(google.Close)
	f.Connections.Store.BigQueryTestURL = google.URL
	usual := shop.Answer
	shop.Answer = func(r bigquerytest.Request) bigquerytest.Answer {
		switch {
		case strings.Contains(r.SQL, "nonsense"):
			return bigquerytest.Answer{Refusal: &bigquerytest.Refusal{Status: 400, Reason: "invalidQuery", Message: "Unrecognized name: nonsense at [2:1]"}}
		case strings.HasPrefix(r.SQL, "SELECT count(CASE"):
			return bigquerytest.Answer{Fields: []bigquerytest.Field{{Name: "f0_", Type: "INTEGER"}, {Name: "f1_", Type: "INTEGER"}}, Rows: [][]any{{"2", "5"}}}
		case strings.Contains(r.SQL, "`shop.orders` WHERE"):
			return bigquerytest.Answer{}
		}
		return usual(r)
	}
	id := f.connect("Cloud", bigquery.Config{Project: bigquerytest.Project, Key: shop.Key(), TestURL: google.URL})
	seg := &glintv1.ContextSegment{ConnectionId: id, Table: "orders", Condition: "status = 'paid'"}
	in := &glintv1.ContextInput{Type: segment, Name: "Paid order", Meaning: "Paid.", Everywhere: true, Segments: []*glintv1.ContextSegment{seg}}
	if e := f.mustCreate(in); e.Entry.Segments[0].Table != "shop.orders" {
		t.Errorf("got %v", e)
	}
	in.Name, seg.Condition = "Other", "nonsense = 1"
	_, err := f.create(in)
	wantCode(t, err, connect.CodeInvalidArgument, "Unrecognized name: nonsense")
	seg.Condition = "status = 'paid'"
	counted, err := f.CountSegment(f.ada, connect.NewRequest(&glintv1.CountSegmentRequest{Segment: seg}))
	if err != nil || counted.Msg.Matching != 2 || counted.Msg.Total != 5 {
		t.Errorf("got %v, %v", counted, err)
	}
	for sql, want := range map[string][]string{
		"SELECT COUNT(*) FROM shop.orders": {"Paid order, not found"},
		"SELECT COUNT(*) FROM `" + bigquerytest.Project + ".shop.orders` AS o WHERE o.status = 'paid'": {"Paid order"},
	} {
		got, err := f.ForSQL(f.ada, id, sql)
		if err != nil || !slices.Equal(describe(got), want) {
			t.Errorf("%s: got %v, %v", sql, got, err)
		}
	}
	if got, err := f.ForTables(f.ada, id, []filters.Table{{Schema: "shop", Name: "orders"}}); err != nil || len(got) != 1 {
		t.Errorf("got %v, %v", got, err)
	}
}
