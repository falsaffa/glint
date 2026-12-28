// Package connections manages customers' databases: their connection details,
// their synced schemas, and the queries Glint runs on them.
package connections

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/timestamppb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/bigquery"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse"
	"github.com/falsaffa/glint/backend/internal/source/mongodb"
	"github.com/falsaffa/glint/backend/internal/source/postgres"
)

// Service implements ConnectionService, SchemaService, QueryService, and
// FilterService.
type Service struct {
	Store  *Store
	Syncer *Syncer
	Limits source.Limits
	// Kept has the results that are kept to be used again. Nil keeps none.
	Kept *Kept
	// Now is the time relative filters are worked out from, and which decides
	// which dates aren't over. Nil means the clock.
	Now func() time.Time
	// Context goes to AI apps with schemas and results. Nil means there's none.
	Context Context
}

var sslModes = map[glintv1.SslMode]string{
	glintv1.SslMode_SSL_MODE_DISABLE:     "disable",
	glintv1.SslMode_SSL_MODE_PREFER:      "prefer",
	glintv1.SslMode_SSL_MODE_REQUIRE:     "require",
	glintv1.SslMode_SSL_MODE_VERIFY_FULL: "verify-full",
}

var syncStates = map[SyncState]glintv1.SyncState{
	SyncPending:   glintv1.SyncState_SYNC_STATE_PENDING,
	SyncRunning:   glintv1.SyncState_SYNC_STATE_RUNNING,
	SyncSucceeded: glintv1.SyncState_SYNC_STATE_SUCCEEDED,
	SyncFailed:    glintv1.SyncState_SYNC_STATE_FAILED,
}

var tableKinds = map[string]glintv1.TableKind{
	"table":             glintv1.TableKind_TABLE_KIND_TABLE,
	"view":              glintv1.TableKind_TABLE_KIND_VIEW,
	"materialized_view": glintv1.TableKind_TABLE_KIND_MATERIALIZED_VIEW,
	"foreign_table":     glintv1.TableKind_TABLE_KIND_FOREIGN_TABLE,
	"collection":        glintv1.TableKind_TABLE_KIND_COLLECTION,
	"time_series":       glintv1.TableKind_TABLE_KIND_TIME_SERIES,
}

var mongoTLS = map[glintv1.MongoTls]mongodb.TLS{
	glintv1.MongoTls_MONGO_TLS_VERIFY:  mongodb.TLSVerify,
	glintv1.MongoTls_MONGO_TLS_REQUIRE: mongodb.TLSRequire,
	glintv1.MongoTls_MONGO_TLS_OFF:     mongodb.TLSOff,
}

var mongoReadFrom = map[glintv1.MongoReadFrom]mongodb.ReadFrom{
	glintv1.MongoReadFrom_MONGO_READ_FROM_SECONDARY_PREFERRED: mongodb.ReadSecondary,
	glintv1.MongoReadFrom_MONGO_READ_FROM_PRIMARY:             mongodb.ReadPrimary,
}

// keyOf finds the key that a map has a value under.
func keyOf[K comparable, V comparable](m map[K]V, value V) K {
	var none K
	for k, v := range m {
		if v == value {
			return k
		}
	}
	return none
}

func sslModeOf(stored string) glintv1.SslMode {
	for mode, name := range sslModes {
		if name == stored {
			return mode
		}
	}
	return glintv1.SslMode_SSL_MODE_UNSPECIFIED
}

func toProto(c Connection) *glintv1.Connection {
	out := &glintv1.Connection{
		Id: c.ID, Name: c.Name, SyncState: syncStates[c.SyncState], SyncError: c.SyncError, TimeZone: c.TimeZone,
	}
	switch cfg := c.Source.(type) {
	case postgres.Config:
		out.Kind = glintv1.ConnectionKind_CONNECTION_KIND_POSTGRES
		out.Host, out.Port, out.Database, out.Username = cfg.Host, uint32(cfg.Port), cfg.Database, cfg.Username
		out.SslMode, out.QueriesAtOnce = sslModeOf(cfg.SSLMode), uint32(cfg.MaxQueries)
	case clickhouse.Config:
		out.Kind = glintv1.ConnectionKind_CONNECTION_KIND_CLICKHOUSE
		out.Host, out.Port, out.Database, out.Username = cfg.Host, uint32(cfg.Port), cfg.Database, cfg.Username
		out.SslMode, out.QueriesAtOnce = sslModeOf(cfg.SSLMode), uint32(cfg.MaxQueries)
	case bigquery.Config:
		out.Kind = glintv1.ConnectionKind_CONNECTION_KIND_BIGQUERY
		out.Bigquery = &glintv1.BigQueryDetails{Project: cfg.Project, ServiceAccount: c.ServiceAccount, MaxQueryBytes: cfg.MaxBytes}
	case mongodb.Config:
		out.Kind = glintv1.ConnectionKind_CONNECTION_KIND_MONGODB
		out.QueriesAtOnce = uint32(cfg.MaxQueries)
		out.Mongodb = &glintv1.MongoDetails{
			Address: cfg.Address, Username: cfg.Username, Database: cfg.Database, AuthDatabase: cfg.AuthDatabase,
			Tls: keyOf(mongoTLS, cfg.TLS), ReadFrom: keyOf(mongoReadFrom, cfg.ReadFrom), ReplicaSet: cfg.ReplicaSet,
		}
	}
	out.QueryFormat = c.language().queryFormat()
	if c.SyncedAt != nil {
		out.SyncedAt = timestamppb.New(*c.SyncedAt)
	}
	return out
}

// fail turns an error into one that is safe to show. Unexpected errors are
// logged and replaced.
func fail(action string, err error) error {
	var (
		connectErr *source.ConnectError
		already    *connect.Error
	)
	switch {
	case errors.As(err, &already):
		return already
	case errors.As(err, &connectErr):
		return tell(connect.CodeFailedPrecondition, connectErr.Error())
	case errors.Is(err, ErrNotFound):
		return tell(connect.CodeNotFound, "This connection doesn't exist any more.")
	case errors.Is(err, ErrNameTaken):
		return tell(connect.CodeAlreadyExists, "Another connection already has this name.")
	case errors.Is(err, context.Canceled):
		return tell(connect.CodeCanceled, "Cancelled.")
	}
	slog.Error("request failed", "action", action, "error", err)
	return tell(connect.CodeInternal, "Something went wrong in Glint. Try again.")
}

// tell makes an error whose message is shown to the user as it is.
func tell(code connect.Code, message string) error {
	return connect.NewError(code, errors.New(message))
}

func invalid(message string) error {
	return tell(connect.CodeInvalidArgument, message)
}

// get looks up a connection by an ID from a request.
func (s *Service) get(ctx context.Context, id string) (Connection, error) {
	if uuid.Validate(id) != nil {
		return Connection{}, ErrNotFound
	}
	return s.Store.Get(ctx, id)
}

// resolve checks the input and fills in the stored password or key when editing.
func (s *Service) resolve(ctx context.Context, id string, in *glintv1.ConnectionInput) (Details, source.Database, error) {
	d := Details{Name: strings.TrimSpace(in.GetName()), TimeZone: cmp.Or(strings.TrimSpace(in.GetTimeZone()), "UTC")}
	switch {
	case d.Name == "":
		return d, nil, invalid("Enter a name.")
	case len(d.Name) > 100:
		return d, nil, invalid("Use a shorter name.")
	case !validTimeZone(d.TimeZone):
		return d, nil, invalid("Choose a time zone from the list.")
	}
	var stored source.Database
	if id != "" {
		conn, err := s.get(ctx, id)
		if err != nil {
			return d, nil, err
		}
		stored = conn.Source
	}
	var (
		src source.Database
		err error
	)
	switch in.GetKind() {
	case glintv1.ConnectionKind_CONNECTION_KIND_UNSPECIFIED, glintv1.ConnectionKind_CONNECTION_KIND_POSTGRES:
		old, same := stored.(postgres.Config)
		if stored != nil && !same {
			return d, nil, errKindChanged
		}
		src, err = resolvePostgres(in, old)
	case glintv1.ConnectionKind_CONNECTION_KIND_BIGQUERY:
		old, same := stored.(bigquery.Config)
		if stored != nil && !same {
			return d, nil, errKindChanged
		}
		if in.GetQueriesAtOnce() != 0 {
			return d, nil, invalid("Glint can't limit how many queries BigQuery runs at once. Leave that out.")
		}
		src, err = s.resolveBigQuery(in.GetBigquery(), old)
	case glintv1.ConnectionKind_CONNECTION_KIND_CLICKHOUSE:
		old, same := stored.(clickhouse.Config)
		if stored != nil && !same {
			return d, nil, errKindChanged
		}
		src, err = resolveClickHouse(in, old)
	case glintv1.ConnectionKind_CONNECTION_KIND_MONGODB:
		old, same := stored.(mongodb.Config)
		if stored != nil && !same {
			return d, nil, errKindChanged
		}
		src, err = resolveMongo(in.GetMongodb(), int(in.GetQueriesAtOnce()), old)
	default:
		err = invalid("Choose Postgres, BigQuery, ClickHouse, or MongoDB.")
	}
	return d, src, err
}

var errKindChanged = invalid("A connection's kind can't change, because its charts' queries are written for it. Add another connection instead.")

const (
	// defaultMaxQueries is about right for a server with 4 cores.
	defaultMaxQueries = 8
	mostMaxQueries    = 100
)

// resolvePostgres reads a Postgres input. old is what's stored, or empty.
func resolvePostgres(in *glintv1.ConnectionInput, old postgres.Config) (source.Database, error) {
	cfg := postgres.Config{
		Host:     strings.TrimSpace(in.GetHost()),
		Port:     uint16(in.GetPort()),
		Database: in.GetDatabase(),
		Username: in.GetUsername(),
		SSLMode:  sslModes[in.GetSslMode()],

		MaxQueries: cmp.Or(int(in.GetQueriesAtOnce()), old.MaxQueries, defaultMaxQueries),
	}
	if err := checkServer(in, cfg.Host, cfg.Database, cfg.SSLMode, cfg.MaxQueries); err != nil {
		return nil, err
	}
	var err error
	cfg.Password, err = password(in, old.Password, cfg.Host != old.Host || cfg.Port != old.Port || cfg.SSLMode != old.SSLMode)
	return cfg, err
}

// resolveClickHouse reads a ClickHouse input. old is what's stored, or empty.
func resolveClickHouse(in *glintv1.ConnectionInput, old clickhouse.Config) (source.Database, error) {
	cfg := clickhouse.Config{
		Host:     strings.TrimSpace(in.GetHost()),
		Port:     uint16(in.GetPort()),
		Database: cmp.Or(strings.TrimSpace(in.GetDatabase()), "default"),
		Username: in.GetUsername(),
		SSLMode:  sslModes[in.GetSslMode()],

		MaxQueries: cmp.Or(int(in.GetQueriesAtOnce()), old.MaxQueries, defaultMaxQueries),
	}
	if err := checkServer(in, cfg.Host, cfg.Database, cfg.SSLMode, cfg.MaxQueries); err != nil {
		return nil, err
	}
	switch {
	case in.GetSslMode() != glintv1.SslMode_SSL_MODE_VERIFY_FULL && in.GetSslMode() != glintv1.SslMode_SSL_MODE_DISABLE:
		return nil, invalid("Choose Verify or Disable for SSL. ClickHouse gets the password itself, so Glint has to know that it's the right server.")
	case strings.Contains(cfg.Username, ":"):
		// It would end there, since HTTP sends both as username:password.
		return nil, invalid("Glint can't sign in to ClickHouse with a username that has a colon.")
	}
	var err error
	cfg.Password, err = password(in, old.Password, cfg.Host != old.Host || cfg.Port != old.Port || cfg.SSLMode != old.SSLMode)
	return cfg, err
}

// checkServer refuses what no server can be reached with. The port and username
// are read from the input as they are.
func checkServer(in *glintv1.ConnectionInput, host, database, sslMode string, maxQueries int) error {
	switch {
	case host == "":
		return invalid("Enter a host.")
	// A comma would mean several hosts and a slash a local socket.
	case strings.ContainsAny(host, ",/@?# \t\r\n"):
		return invalid("Enter only the host name or IP address, without a port or path.")
	case in.GetPort() < 1 || in.GetPort() > 65535:
		return invalid("Enter a port between 1 and 65535.")
	case database == "":
		return invalid("Enter a database.")
	case in.GetUsername() == "":
		return invalid("Enter a username.")
	case sslMode == "":
		return invalid("Choose an SSL mode.")
	case maxQueries > mostMaxQueries:
		return invalid("Let between 1 and 100 queries run at once.")
	}
	return nil
}

// password is the input's, or the stored one if it has none. moved says whether
// the connection would send it elsewhere, or in another way.
func password(in *glintv1.ConnectionInput, stored string, moved bool) (string, error) {
	if in.GetPassword() != "" {
		return in.GetPassword(), nil
	}
	// Otherwise someone could capture the password by pointing the
	// connection at their own server.
	if stored != "" && moved {
		return "", invalid("Enter the password again, because the host, port, or SSL mode changed.")
	}
	return stored, nil
}

// forget closes what's kept open for a database's old settings, now that they
// changed or were deleted. Only MongoDB keeps a client.
func forget(src source.Database) {
	if cfg, ok := src.(mongodb.Config); ok {
		mongodb.Forget(cfg)
	}
}

// resolveMongo reads a MongoDB input. old is what's stored, or empty.
func resolveMongo(in *glintv1.MongoInput, queriesAtOnce int, old mongodb.Config) (source.Database, error) {
	cfg := mongodb.Config{
		Address:      strings.TrimSpace(in.GetAddress()),
		Username:     in.GetUsername(),
		Password:     in.GetPassword(),
		Database:     strings.TrimSpace(in.GetDatabase()),
		AuthDatabase: cmp.Or(strings.TrimSpace(in.GetAuthDatabase()), "admin"),
		TLS:          mongoTLS[cmp.Or(in.GetTls(), glintv1.MongoTls_MONGO_TLS_VERIFY)],
		ReadFrom:     mongoReadFrom[cmp.Or(in.GetReadFrom(), glintv1.MongoReadFrom_MONGO_READ_FROM_SECONDARY_PREFERRED)],
		ReplicaSet:   strings.TrimSpace(in.GetReplicaSet()),
		MaxQueries:   cmp.Or(queriesAtOnce, old.MaxQueries, defaultMaxQueries),
	}
	if err := mongodb.CheckAddress(cfg.Address); cfg.Address != "" && err != nil {
		return nil, invalid(err.Error())
	}
	switch {
	case cfg.Address == "":
		return nil, invalid("Enter the address.")
	case cfg.Database == "":
		return nil, invalid("Enter the database to read.")
	case strings.ContainsAny(cfg.Database, `/\. "$`) || len(cfg.Database) > 63:
		return nil, invalid("Enter only the database's name, without dots, slashes, or spaces.")
	case cfg.Username == "":
		return nil, invalid("Enter a username.")
	case cfg.TLS == "" || cfg.ReadFrom == "":
		return nil, invalid("Choose how to use TLS, and which server to read from.")
	case cfg.IsSRV() && cfg.TLS != mongodb.TLSVerify:
		return nil, invalid("A mongodb+srv:// address always checks the server's certificate. Choose Verify for TLS.")
	case cfg.MaxQueries > mostMaxQueries:
		return nil, invalid("Let between 1 and 100 queries run at once.")
	}
	if cfg.Password == "" {
		// Otherwise someone could capture the password by pointing the
		// connection at their own server.
		if old.Password != "" && (cfg.Address != old.Address || cfg.TLS != old.TLS || cfg.ReplicaSet != old.ReplicaSet) {
			return nil, invalid("Enter the password again, because the address, replica set, or TLS changed.")
		}
		cfg.Password = old.Password
	}
	if cfg.Password == "" {
		return nil, invalid("Enter the password.")
	}
	return cfg, nil
}

const (
	// defaultMaxQueryBytes is what a new BigQuery connection's queries can read.
	defaultMaxQueryBytes = 100 << 30
	// minMaxQueryBytes is the least BigQuery charges for, so less refuses every query.
	minMaxQueryBytes = 10 << 20
)

// projectID is a project's ID, perhaps with the domain that old ones have.
var projectID = regexp.MustCompile(`^([a-z0-9.-]+:)?[a-z][a-z0-9-]{3,61}[a-z0-9]$`)

// resolveBigQuery reads a BigQuery input. old is what's stored, or empty. The
// project can change without the key, since the key only ever goes to Google.
func (s *Service) resolveBigQuery(in *glintv1.BigQueryInput, old bigquery.Config) (source.Database, error) {
	cfg := bigquery.Config{
		Project: strings.TrimSpace(in.GetProject()), Key: strings.TrimSpace(in.GetServiceAccountKey()),
		MaxBytes: defaultMaxQueryBytes, TestURL: s.Store.BigQueryTestURL,
	}
	if cfg.Key == "" {
		cfg.Key = old.Key
	}
	if cfg.Key == "" {
		return nil, invalid("Add the service account's key.")
	}
	key, err := bigquery.ParseKey(cfg.Key)
	if err != nil {
		return nil, invalid(err.Error())
	}
	cfg.Project = cmp.Or(cfg.Project, key.Project)
	if !projectID.MatchString(cfg.Project) {
		return nil, invalid("Enter the project's ID, such as my-shop-123456, rather than its name or number.")
	}
	if in.MaxQueryBytes != nil {
		cfg.MaxBytes = in.GetMaxQueryBytes()
	}
	if cfg.MaxBytes != 0 && cfg.MaxBytes < minMaxQueryBytes {
		return nil, invalid("Let each query read at least 10 MB, which is the least BigQuery charges for.")
	}
	return cfg, nil
}

func (s *Service) TestConnection(ctx context.Context, req *connect.Request[glintv1.TestConnectionRequest]) (*connect.Response[glintv1.TestConnectionResponse], error) {
	// Connections are made, changed, and deleted only by admins.
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	_, src, err := s.resolve(ctx, req.Msg.Id, req.Msg.Input)
	if err != nil {
		return nil, fail("test connection", err)
	}
	report, err := src.Test(ctx)
	if err != nil {
		return nil, fail("test connection", err)
	}
	return connect.NewResponse(&glintv1.TestConnectionResponse{
		CanWrite: report.CanWrite, SeesNothing: report.SeesNothing, MostConnections: uint32(report.MostConnections),
	}), nil
}

// save tests the connection, stores it with write, and starts a sync.
func (s *Service) save(ctx context.Context, existingID string, in *glintv1.ConnectionInput, write func(d Details, src source.Database) (string, error)) (*glintv1.Connection, error) {
	d, src, err := s.resolve(ctx, existingID, in)
	if err != nil {
		return nil, err
	}
	if _, err := src.Test(ctx); err != nil {
		return nil, err
	}
	id, err := write(d, src)
	if err != nil {
		return nil, err
	}
	// The connection is saved by now, so a queueing problem isn't a reason to
	// report failure. The sync stays pending and can be started by hand.
	if err := s.Syncer.Enqueue(ctx, id); err != nil {
		slog.Error("couldn't queue a schema sync", "connection", id, "error", err)
	}
	conn, err := s.Store.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	return toProto(conn), nil
}

func (s *Service) CreateConnection(ctx context.Context, req *connect.Request[glintv1.CreateConnectionRequest]) (*connect.Response[glintv1.CreateConnectionResponse], error) {
	// Connections are made, changed, and deleted only by admins.
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	conn, err := s.save(ctx, "", req.Msg.Input, func(d Details, src source.Database) (string, error) {
		id := uuid.NewString()
		return id, s.Store.Create(ctx, id, d, src)
	})
	if err != nil {
		return nil, fail("create connection", err)
	}
	return connect.NewResponse(&glintv1.CreateConnectionResponse{Connection: conn}), nil
}

func (s *Service) UpdateConnection(ctx context.Context, req *connect.Request[glintv1.UpdateConnectionRequest]) (*connect.Response[glintv1.UpdateConnectionResponse], error) {
	// Connections are made, changed, and deleted only by admins.
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	id := req.Msg.Id
	if id == "" {
		return nil, fail("update connection", ErrNotFound)
	}
	conn, err := s.save(ctx, id, req.Msg.Input, func(d Details, src source.Database) (string, error) {
		before, err := s.Store.Get(ctx, id)
		if err != nil {
			return "", err
		}
		if err := s.Store.Update(ctx, id, d, src); err != nil {
			return "", err
		}
		forget(before.Source)
		return id, nil
	})
	if err != nil {
		return nil, fail("update connection", err)
	}
	return connect.NewResponse(&glintv1.UpdateConnectionResponse{Connection: conn}), nil
}

func (s *Service) GetConnection(ctx context.Context, req *connect.Request[glintv1.GetConnectionRequest]) (*connect.Response[glintv1.GetConnectionResponse], error) {
	// Connections are made, changed, and deleted only by admins.
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	conn, err := s.get(ctx, req.Msg.Id)
	if err != nil {
		return nil, fail("get connection", err)
	}
	return connect.NewResponse(&glintv1.GetConnectionResponse{Connection: toProto(conn)}), nil
}

func (s *Service) ListConnections(ctx context.Context, _ *connect.Request[glintv1.ListConnectionsRequest]) (*connect.Response[glintv1.ListConnectionsResponse], error) {
	list, recorded, err := s.Store.List(ctx)
	if err != nil {
		return nil, fail("list connections", err)
	}
	// Only those the user can query, so the database picker offers nothing else.
	ids, all, err := s.Store.Queryable(ctx)
	if err != nil {
		return nil, fail("list connections", err)
	}
	res := &glintv1.ListConnectionsResponse{QueriesRecorded: recorded}
	for _, c := range list {
		if all || ids[c.ID] {
			res.Connections = append(res.Connections, toProto(c))
		}
	}
	if s.Context != nil && auth.FromApp(ctx) {
		if res.Context, err = s.Context.Overview(ctx); err != nil {
			return nil, fail("list connections", err)
		}
	}
	return connect.NewResponse(res), nil
}

func (s *Service) DeleteConnection(ctx context.Context, req *connect.Request[glintv1.DeleteConnectionRequest]) (*connect.Response[glintv1.DeleteConnectionResponse], error) {
	// Connections are made, changed, and deleted only by admins.
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	if uuid.Validate(req.Msg.Id) != nil {
		return nil, fail("delete connection", ErrNotFound)
	}
	before, err := s.Store.Get(ctx, req.Msg.Id)
	if err != nil {
		return nil, fail("delete connection", err)
	}
	if err := s.Store.Delete(ctx, req.Msg.Id); err != nil {
		return nil, fail("delete connection", err)
	}
	forget(before.Source)
	return connect.NewResponse(&glintv1.DeleteConnectionResponse{}), nil
}

func (s *Service) SyncSchema(ctx context.Context, req *connect.Request[glintv1.SyncSchemaRequest]) (*connect.Response[glintv1.SyncSchemaResponse], error) {
	// Connections are made, changed, and deleted only by admins.
	if err := auth.RequireAdmin(ctx); err != nil {
		return nil, err
	}
	conn, err := s.get(ctx, req.Msg.ConnectionId)
	if err != nil {
		return nil, fail("sync schema", err)
	}
	if err := s.Store.RequestSync(ctx, conn.ID); err != nil {
		return nil, fail("sync schema", err)
	}
	if err := s.Syncer.Enqueue(ctx, conn.ID); err != nil {
		return nil, fail("sync schema", err)
	}
	return connect.NewResponse(&glintv1.SyncSchemaResponse{}), nil
}

// clickHouseNotes are what surprises people who know other databases, which AI
// apps get with the schema. Everything else about SQL, they know.
const clickHouseNotes = `This is ClickHouse. What's easy to get wrong:
- When a table's engine has Replacing, Collapsing, Summing, Aggregating, or Coalescing in its name, a row can be there more than once. Write FINAL after the table's name and alias to read each once: FROM orders AS o FINAL.
- A primary key is what a table is sorted by. Many rows can share one.
- A LEFT JOIN gives 0 or '' where nothing matched, not NULL, unless the SQL ends with SETTINGS join_use_nulls = 1. WITH ROLLUP does the same for what a row totals over, unless it ends with SETTINGS group_by_use_nulls = 1.
- SETTINGS goes at the very end of the SQL. FORMAT isn't accepted.`

func (s *Service) GetSchema(ctx context.Context, req *connect.Request[glintv1.GetSchemaRequest]) (*connect.Response[glintv1.GetSchemaResponse], error) {
	conn, err := s.queryable(ctx, req.Msg.ConnectionId)
	if err != nil {
		return nil, fail("get schema", err)
	}
	tables, err := s.Store.Schema(ctx, conn.ID)
	if err != nil {
		return nil, fail("get schema", err)
	}
	res := &glintv1.GetSchemaResponse{}
	var returned []filters.Table
	for _, t := range tables {
		if len(req.Msg.Tables) > 0 && !slices.Contains(req.Msg.Tables, t.Name) && !slices.Contains(req.Msg.Tables, t.Schema+"."+t.Name) {
			continue
		}
		out := &glintv1.Table{Id: t.ID, Schema: t.Schema, Name: t.Name, Kind: tableKinds[t.Kind], Comment: t.Comment, Engine: t.Engine}
		if req.Msg.NamesOnly {
			res.Tables = append(res.Tables, out)
			continue
		}
		for _, c := range t.Columns {
			out.Columns = append(out.Columns, &glintv1.Column{
				Name: c.Name, Type: c.Type, Nullable: c.Nullable, PrimaryKey: c.PrimaryKeyPosition != nil, Comment: c.Comment,
				Seen: c.Seen,
			})
		}
		for _, fk := range t.ForeignKeys {
			out.ForeignKeys = append(out.ForeignKeys, &glintv1.ForeignKey{
				Name: fk.Name, Columns: fk.Columns,
				TargetSchema: fk.Target.Schema, TargetTable: fk.Target.Name, TargetColumns: fk.TargetColumns,
			})
		}
		res.Tables = append(res.Tables, out)
		returned = append(returned, filters.Table{Schema: t.Schema, Name: t.Name})
	}
	if _, ok := conn.Source.(clickhouse.Config); ok && auth.FromApp(ctx) {
		res.SqlNotes = clickHouseNotes
	}
	if s.Context != nil && auth.FromApp(ctx) && len(returned) > 0 {
		if res.Context, err = s.Context.ForTables(ctx, conn.ID, returned); err != nil {
			return nil, fail("get schema", err)
		}
	}
	return connect.NewResponse(res), nil
}

func (s *Service) RunQuery(ctx context.Context, req *connect.Request[glintv1.RunQueryRequest]) (*connect.Response[glintv1.RunQueryResponse], error) {
	if _, err := s.queryable(ctx, req.Msg.ConnectionId); err != nil {
		s.refused(ctx, err, glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN, req.Msg.ConnectionId, req.Msg.Query, req.Msg.Filters)
		return nil, fail("run query", err)
	}
	query, values := req.Msg.Query, req.Msg.Filters
	if req.Msg.StopAfterStep > 0 {
		var (
			queryErr *glintv1.QueryError
			err      error
		)
		query, values, queryErr, err = s.stopAfter(ctx, req.Msg.ConnectionId, query, int(req.Msg.StopAfterStep), values)
		switch {
		case err != nil:
			return nil, err
		case queryErr != nil:
			return connect.NewResponse(&glintv1.RunQueryResponse{Outcome: &glintv1.RunQueryResponse_Error{Error: queryErr}}), nil
		}
	}
	result, queryErr, err := s.Run(ctx, req.Msg.ConnectionId, query, values)
	switch {
	case err != nil:
		return nil, err
	case queryErr != nil:
		return connect.NewResponse(&glintv1.RunQueryResponse{Outcome: &glintv1.RunQueryResponse_Error{Error: queryErr}}), nil
	}
	return connect.NewResponse(&glintv1.RunQueryResponse{
		Outcome: &glintv1.RunQueryResponse_Result{Result: result},
		Context: ContextForSQL(ctx, s.Context, req.Msg.ConnectionId, query),
	}), nil
}

// Run runs sql on a connection with filter values. The database's own
// complaints, and filters that can't be applied, come back as a QueryError.
// Other errors are ready to return from the API.
func (s *Service) Run(ctx context.Context, connectionID, sql string, values []*glintv1.FilterValue) (*glintv1.QueryResult, *glintv1.QueryError, error) {
	result, _, queryErr, err := s.RunKept(ctx, connectionID, sql, values, Keep{})
	return result, queryErr, err
}

// RunKept is Run for a result that may be kept, and used again. ranAt is when
// the result's query ran. Whoever calls it checks that the person may see the
// result, since a kept one is given without asking the database.
func (s *Service) RunKept(ctx context.Context, connectionID, sql string, values []*glintv1.FilterValue, keep Keep) (result *glintv1.QueryResult, ranAt time.Time, queryErr *glintv1.QueryError, err error) {
	conn, err := s.get(ctx, connectionID)
	if err != nil {
		return nil, time.Time{}, nil, fail("run query", err)
	}
	if strings.TrimSpace(sql) == "" {
		return nil, time.Time{}, nil, invalid("Enter a query.")
	}
	running := s.startQuery(ctx, conn, audit.Query{Action: glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN, SQL: sql, Filters: values})
	a := s.Kept.get(ctx, question{keep: keep, conn: conn, sql: sql, values: values}, s.now, func(ctx context.Context) answer {
		return s.ask(ctx, conn, sql, values)
	})
	if a.shared {
		running.KeptFrom(a.ranAt)
	} else {
		running.Waited(a.waited)
	}
	endQuery(ctx, running, len(a.result.GetRows()), a.err)
	if a.err != nil {
		queryErr, err = explain(a.err, values)
		return nil, time.Time{}, queryErr, err
	}
	return a.result, a.ranAt, nil, nil
}

// ask asks the database.
func (s *Service) ask(ctx context.Context, conn Connection, sql string, values []*glintv1.FilterValue) answer {
	// A filter that can't be applied is explained like a query error, so the
	// query never runs without it.
	sql, params, err := s.applyFilters(ctx, conn, sql, values)
	if err != nil {
		return answer{err: err}
	}
	asked := s.now()
	result, waited, err := s.Store.query(ctx, conn, sql, params, s.Limits)
	if err != nil {
		return answer{err: err, waited: waited}
	}
	out := &glintv1.QueryResult{Truncated: result.Truncated, DurationMs: result.Duration.Milliseconds()}
	for _, c := range result.Columns {
		out.Columns = append(out.Columns, &glintv1.ResultColumn{Name: c.Name, Type: c.Type})
	}
	for _, row := range result.Rows {
		out.Rows = append(out.Rows, resultRow(row))
	}
	if result.Totals != nil {
		out.Totals = resultRow(result.Totals)
	}
	return answer{result: out, ranAt: asked.Add(waited), waited: waited}
}

func resultRow(row []*string) *glintv1.ResultRow {
	values := make([]*glintv1.ResultValue, len(row))
	for i, text := range row {
		values[i] = &glintv1.ResultValue{Text: text}
	}
	return &glintv1.ResultRow{Values: values}
}

// explain turns why a query didn't work into a QueryError, if it's the
// database's or a filter's, or else into an error to return from the API. It
// leaves err as it is, since several people may have it.
func explain(err error, values []*glintv1.FilterValue) (*glintv1.QueryError, error) {
	var (
		queryErr  *source.QueryError
		filterErr *filters.Error
	)
	if errors.As(err, &filterErr) {
		queryErr = &source.QueryError{Message: filterErr.Message}
	} else if !errors.As(err, &queryErr) {
		return nil, fail("run query", err)
	}
	message := queryErr.Message
	if name, ok := rejectedFilter(queryErr, values); ok {
		message = fmt.Sprintf("The filter “%s” has a value its column can't hold: %s", name, message)
	}
	return &glintv1.QueryError{Message: message, Detail: queryErr.Detail, Hint: queryErr.Hint, Position: queryErr.Position}, nil
}

// rejectedFilter finds the text filter whose value Postgres or ClickHouse
// refused, as they do for a value that isn't one of an enum's. Glint checks
// numbers, IDs, and true or false itself, before the query runs.
func rejectedFilter(e *source.QueryError, values []*glintv1.FilterValue) (string, bool) {
	quote := `"`
	switch e.Code {
	case "22P02":
	case clickhouse.CodeNotInEnum:
		quote = "'"
	default:
		return "", false
	}
	for _, v := range values {
		for _, text := range v.GetText().GetValues() {
			if v.Name != "" && strings.Contains(e.Message, quote+text+quote) {
				return v.Name, true
			}
		}
	}
	return "", false
}
