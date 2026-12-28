// Package source describes customers' databases: what Glint can ask of one, and
// what comes back. The packages under it, one for each kind of database, are
// the only code that connects to them: everything Glint reads goes through here.
package source

import (
	"context"
	"errors"
	"time"
)

// Database is a customer's database, and how to reach it. It can hold a
// password or a key, so never log one or return it from the API.
type Database interface {
	// Test connects and checks that Glint can use the database. A failure is a
	// ConnectError.
	Test(ctx context.Context) (Report, error)
	// ReadSchema reads what tables there are. It never reads their rows.
	ReadSchema(ctx context.Context) (*Schema, error)
	// Query runs one read-only statement. Cancelling ctx cancels it in the
	// database. A statement the database refuses is a QueryError.
	Query(ctx context.Context, sql string, params []Param, limits Limits) (*Result, error)
}

// Report is what Test found that is worth a warning.
type Report struct {
	// CanWrite is whether the user is able to change data.
	CanWrite bool
	// SeesNothing is whether there is no table for the user to read, when that's
	// likely to be a mistake.
	SeesNothing bool
	// MostConnections is how many connections the database lets the user have
	// open. Zero means it doesn't say.
	MostConnections int
}

// ErrFull is why a ConnectError happened when the database has as many
// connections open as it allows, which may be over in a moment.
var ErrFull = errors.New("the database allows no more connections")

// ConnectError is a failure to connect. Its message is written for the user.
type ConnectError struct {
	message string
	cause   error
}

// NewConnectError makes a ConnectError. The cause is for logs, and can be nil.
func NewConnectError(message string, cause error) *ConnectError {
	return &ConnectError{message: message, cause: cause}
}

func (e *ConnectError) Error() string { return e.message }
func (e *ConnectError) Unwrap() error { return e.cause }

// Limits stop one query from overloading Glint or the customer's database.
type Limits struct {
	Duration time.Duration
	Rows     int
	Bytes    int
	// Wait is how much longer the database may take to start, such as when it was
	// asleep. Only ClickHouse uses it.
	Wait time.Duration
}

type Result struct {
	Columns []ResultColumn
	Rows    [][]*string
	// Totals is the row that ClickHouse's WITH TOTALS adds apart from the others.
	// Nil means there is none, or that rows were left out, so it can't be trusted.
	Totals []*string
	// Truncated means a limit was reached and rows were left out.
	Truncated bool
	Duration  time.Duration
}

// Count is how many rows there are. A nil result has none.
func (r *Result) Count() int {
	if r == nil {
		return 0
	}
	return len(r.Rows)
}

type ResultColumn struct {
	Name string
	// Type is the database's own name for it, such as int8 in Postgres.
	Type string
}

// QueryError is a query that the database didn't complete. It is written for
// the user and can quote their data, so it must not be logged.
type QueryError struct {
	Message string
	Detail  string
	Hint    string
	// Position counts characters from 1. Zero means it isn't known.
	Position int32
	// Code is Postgres's SQLSTATE, or ClickHouse's number for the error.
	Code string
}

func (e *QueryError) Error() string { return e.Message }

// Type is what a parameter holds, in words every kind of database shares.
type Type string

const (
	// Unknown is a type Glint leaves to the database, such as an enum.
	Unknown Type = ""
	Date    Type = "date"
	// Clock is a date and time with no time zone.
	Clock Type = "clock"
	// Moment is a single moment, wherever you are.
	Moment  Type = "moment"
	Int16   Type = "int16"
	Int32   Type = "int32"
	Int64   Type = "int64"
	Decimal Type = "decimal"
	Float32 Type = "float32"
	// Float64 is also MongoDB's double, as it keeps most numbers.
	Float64 Type = "float64"
	// Number is one whose column can hold any kind.
	Number Type = "number"
	Bool   Type = "bool"
	Text   Type = "text"
	UUID   Type = "uuid"
)

// Param is a value for a statement's parameter.
type Param struct {
	// Type is the parameter's type, or a list's elements'. Postgres works it out
	// from the statement, and ignores this.
	Type Type
	// Format writes the value for a type. Its error is written for the user.
	Format func(Type) (Value, error)
}

// Value is a parameter's value: a text, or a list of them when List isn't nil.
type Value struct {
	Text string
	List []string
}

// Schema describes the tables that the connection's user can read.
type Schema struct {
	Tables      []Table
	ForeignKeys []ForeignKey
}

type TableName struct {
	Schema string
	Name   string
}

type Table struct {
	TableName
	// Kind is table, view, materialized_view, foreign_table, collection, or time_series.
	Kind    string
	Comment string
	// Engine is how a ClickHouse table stores its rows. Other databases have none.
	Engine  string
	Columns []Column
}

type Column struct {
	Name     string
	Type     string
	Nullable bool
	Position int32
	// PrimaryKeyPosition is nil for columns outside the primary key. In ClickHouse,
	// rows can share one.
	PrimaryKeyPosition *int32
	Comment            string
	// Seen is the share of sampled documents that have the field, from 0 to 1,
	// for a database whose columns come from its rows. Nil for the others.
	Seen *float64
}

type ForeignKey struct {
	Name          string
	Table         TableName
	Columns       []string
	Target        TableName
	TargetColumns []string
}
