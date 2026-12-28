// Package testdb gives each test its own empty Postgres or MongoDB database.
package testdb

import (
	"cmp"
	"context"
	"crypto/rand"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
)

// `make test` starts these throwaway servers.
const (
	defaultURL       = "postgres://glint:test@localhost:5433/postgres?sslmode=disable"
	defaultSourceURL = "postgres://glint:test@localhost:5435/postgres?sslmode=disable"
)

// New creates a Glint database, drops it when the test ends, and returns its URL.
func New(t *testing.T) string {
	t.Helper()
	return create(t, "GLINT_TEST_DATABASE_URL", defaultURL)
}

// NewSource is like New, but stands in for a customer's database. It runs on
// the oldest Postgres version that Glint supports.
func NewSource(t *testing.T) string {
	t.Helper()
	return create(t, "GLINT_TEST_SOURCE_DATABASE_URL", defaultSourceURL)
}

// NewNewestSource is like NewSource, but on the newest Postgres: the one the
// Glint database runs on. Some ways of writing exist only in newer versions.
func NewNewestSource(t *testing.T) string {
	t.Helper()
	return create(t, "GLINT_TEST_DATABASE_URL", defaultURL)
}

func create(t *testing.T, variable, fallback string) string {
	t.Helper()
	serverURL := os.Getenv(variable)
	if serverURL == "" {
		serverURL = fallback
	}
	name := "test_" + strings.ToLower(rand.Text())
	exec(t, serverURL, "CREATE DATABASE "+name)
	t.Cleanup(func() {
		// Not DROP DATABASE … WITH (FORCE), which a source on Postgres 12 or older doesn't have.
		exec(t, serverURL, "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '"+name+"' AND pid <> pg_backend_pid()")
		exec(t, serverURL, "DROP DATABASE "+name)
	})

	u, err := url.Parse(serverURL)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	return u.String()
}

func exec(t *testing.T, serverURL, sql string) {
	t.Helper()
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, serverURL)
	if err != nil {
		t.Fatalf("connect to the test Postgres (is it running? use `make test`): %v", err)
	}
	defer conn.Close(ctx)
	if _, err := conn.Exec(ctx, sql); err != nil {
		t.Fatal(err)
	}
}

// The MongoDB servers `make test` starts, on the oldest version Glint supports
// and the newest. Each is a replica set of one.
const (
	defaultMongoOldest = "127.0.0.1:27150"
	defaultMongoNewest = "127.0.0.1:27190"
	mongoAdmin         = "glint"
	mongoAdminPassword = "test"
)

// Mongo is an empty database on a test MongoDB, dropped with its users when the
// test ends.
type Mongo struct {
	// Address is host:port, for a source's Config.
	Address  string
	Database string
	// Version is the server's, such as "5.0".
	Version string
	admin   *mongo.Client
	t       *testing.T
}

// NewMongos gives a test a database on each test MongoDB, oldest first.
func NewMongos(t *testing.T) []*Mongo {
	t.Helper()
	return []*Mongo{
		newMongo(t, "GLINT_TEST_MONGODB_OLDEST", defaultMongoOldest, "5.0"),
		newMongo(t, "GLINT_TEST_MONGODB_NEWEST", defaultMongoNewest, "9.0"),
	}
}

func newMongo(t *testing.T, variable, fallback, version string) *Mongo {
	t.Helper()
	address := cmp.Or(os.Getenv(variable), fallback)
	client, err := mongo.Connect(options.Client().SetHosts([]string{address}).SetReplicaSet("rs0").
		SetAuth(options.Credential{Username: mongoAdmin, Password: mongoAdminPassword, AuthSource: "admin"}).
		SetServerSelectionTimeout(10 * time.Second))
	if err != nil {
		t.Fatal(err)
	}
	m := &Mongo{Address: address, Database: "test_" + strings.ToLower(rand.Text()), Version: version, admin: client, t: t}
	ctx := context.Background()
	if err := client.Ping(ctx, nil); err != nil {
		t.Fatalf("connect to the test MongoDB %s (is it running? use `make test`): %v", version, err)
	}
	t.Cleanup(func() {
		_ = client.Database(m.Database).RunCommand(ctx, bson.D{{Key: "dropAllUsersFromDatabase", Value: 1}}).Err()
		_ = client.Database(m.Database).Drop(ctx)
		_ = client.Disconnect(ctx)
	})
	return m
}

// DB is the database, for the test to fill in as an admin.
func (m *Mongo) DB() *mongo.Database { return m.admin.Database(m.Database) }

// MongoPassword is every test user's password, long enough to look for in logs.
const MongoPassword = "correct-horse-battery-mongo"

// User adds a user, defined in the test's database, with roles on it, such as
// "read" or "readWrite". It returns its name. Its password is MongoPassword.
func (m *Mongo) User(roles ...string) string {
	m.t.Helper()
	name := "user_" + strings.ToLower(rand.Text())[:8]
	granted := bson.A{}
	for _, r := range roles {
		granted = append(granted, bson.D{{Key: "role", Value: r}, {Key: "db", Value: m.Database}})
	}
	err := m.DB().RunCommand(context.Background(), bson.D{{Key: "createUser", Value: name}, {Key: "pwd", Value: MongoPassword}, {Key: "roles", Value: granted}}).Err()
	if err != nil {
		m.t.Fatal(err)
	}
	return name
}
