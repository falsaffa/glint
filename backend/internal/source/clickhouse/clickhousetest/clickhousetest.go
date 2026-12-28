// Package clickhousetest gives each test its own database on the ClickHouse
// servers that `make test` starts.
package clickhousetest

import (
	"bytes"
	"context"
	"crypto/rand"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

const (
	host = "localhost"
	// Username and Password are for an account that may do anything.
	Username = "glint"
	Password = "test"
)

// Database is one for a test to fill. It's on the oldest ClickHouse that Glint
// supports, or on the newest with long-term support.
type Database struct {
	Host string
	Port uint16
	Name string
}

// Oldest makes a database on the oldest ClickHouse that Glint supports.
func Oldest(t *testing.T) *Database { return create(t, 1244) }

// Newest makes a database on the newest ClickHouse with long-term support.
func Newest(t *testing.T) *Database { return create(t, 1245) }

// OnEach runs a test on both.
func OnEach(t *testing.T, test func(t *testing.T, db *Database)) {
	t.Run("oldest", func(t *testing.T) { test(t, Oldest(t)) })
	t.Run("newest", func(t *testing.T) { test(t, Newest(t)) })
}

func create(t *testing.T, port uint16) *Database {
	t.Helper()
	db := &Database{Host: host, Port: port, Name: "test_" + strings.ToLower(rand.Text())}
	db.run(t, "", "CREATE DATABASE "+db.Name)
	t.Cleanup(func() { db.run(t, "", "DROP DATABASE "+db.Name) })
	return db
}

// Exec runs statements in the database, as an account that may do anything.
func (db *Database) Exec(t *testing.T, statements ...string) {
	t.Helper()
	for _, sql := range statements {
		db.run(t, db.Name, sql)
	}
}

// User makes a user, whose password is Password too, and drops it when the test
// ends. Each grant is what goes before TO, such as "SELECT ON shop.*". Settings
// can be empty, and are its profile's.
func (db *Database) User(t *testing.T, settings string, grants ...string) string {
	t.Helper()
	name := "user_" + strings.ToLower(rand.Text())
	sql := "CREATE USER " + name + " IDENTIFIED BY '" + Password + "'"
	if settings != "" {
		sql += " SETTINGS " + settings
	}
	db.Exec(t, sql)
	t.Cleanup(func() { db.run(t, "", "DROP USER "+name) })
	for _, grant := range grants {
		db.Exec(t, "GRANT "+grant+" TO "+name)
	}
	return name
}

// Ask runs one query as that account, and returns its answer as text.
func (db *Database) Ask(t *testing.T, sql string) string {
	t.Helper()
	return strings.TrimSpace(db.run(t, db.Name, sql))
}

func (db *Database) run(t *testing.T, database, sql string) string {
	t.Helper()
	// The oldest version was still trying out these types.
	settings := url.Values{"database": {database}, "allow_experimental_json_type": {"1"}, "allow_experimental_dynamic_type": {"1"}}
	address := url.URL{Scheme: "http", Host: db.Host + ":" + strconv.Itoa(int(db.Port)), Path: "/", RawQuery: settings.Encode()}
	// Cleaning up runs after the test's own context has ended.
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, address.String(), bytes.NewBufferString(sql))
	if err != nil {
		t.Fatal(err)
	}
	req.SetBasicAuth(Username, Password)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("connect to the test ClickHouse (is it running? use `make test`): %v", err)
	}
	defer res.Body.Close()
	answer, _ := io.ReadAll(res.Body)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("%s: %s", sql, answer)
	}
	return string(answer)
}
