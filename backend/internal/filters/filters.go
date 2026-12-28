// Package filters finds the conditions in a query's SQL that a Chart Filter
// can change, such as created_at >= '2026-01-01' or status = 'paid', and its
// time grains, such as the month in date_trunc('month', created_at). It only
// reads SQL, with the database's own parser, and never connects to a database.
package filters

import (
	"cmp"
	"slices"
	"strings"

	pg "github.com/pganalyze/pg_query_go/v6"
	pgquery "github.com/wasilibs/go-pgquery"

	"github.com/falsaffa/glint/backend/internal/source"
)

// Dialect is a database's own kind of SQL.
type Dialect string

const (
	Postgres   Dialect = "postgres"
	BigQuery   Dialect = "bigquery"
	ClickHouse Dialect = "clickhouse"
)

// Kind is what a target's column holds, which says what values a filter on it takes.
type Kind string

const (
	Date    Kind = "date"
	Text    Kind = "text"
	Number  Kind = "number"
	Boolean Kind = "boolean"
	// Grain isn't a condition: it's the unit that a SELECT groups time by.
	Grain Kind = "grain"
)

// TextValues is a list of values, or every value but them when Negated.
type TextValues struct {
	Values  []string
	Negated bool
}

// NumberRange is the numbers between From and To. Either end can be left
// open, but not both. Equals is a range whose ends are the same and included.
type NumberRange struct {
	From, To *NumberBound
}

// NumberBound is one end of a NumberRange. Value is a number as written, such
// as 9.99, so no digits are lost.
type NumberBound struct {
	Value     string
	Inclusive bool
}

// BoolValue is true or false. OrEmpty also lets nulls through, as IS NOT TRUE does.
type BoolValue struct {
	Value   bool
	OrEmpty bool
}

type Unit string

const (
	// Second, Minute, and Hour are only for time grains, not for periods.
	Second  Unit = "second"
	Minute  Unit = "minute"
	Hour    Unit = "hour"
	Day     Unit = "day"
	Week    Unit = "week"
	Month   Unit = "month"
	Quarter Unit = "quarter"
	Year    Unit = "year"
)

type RelativeKind string

const (
	// Last is the N units up to now.
	Last RelativeKind = "last"
	// This is the current unit, such as this month.
	This RelativeKind = "this"
	// Previous is the whole unit before the current one.
	Previous RelativeKind = "previous"
)

// Bound is one end of a period: a date such as 2026-01-01, or a time such as
// 2026-01-01T09:00:00, with its offset if it was written with one.
type Bound struct {
	Value     string
	Inclusive bool
}

type Relative struct {
	Kind  RelativeKind
	Count int // only for Last
	Unit  Unit
}

// Range is a time period. Exactly one of AllTime, an absolute range (From, To,
// or both), and Relative is set.
type Range struct {
	AllTime  bool
	From, To *Bound
	Relative *Relative
}

// Span is a part of the SQL, in bytes.
type Span struct{ Start, End int }

// Target is the conditions of one kind on one column in one WHERE, JOIN … ON,
// or HAVING. A Chart Filter changes targets. A time grain is a target too:
// every date_trunc of one column in one SELECT.
type Target struct {
	// Key stays the same while the conditions stay in the same place on the
	// same column, even if the SQL around them or their values change.
	Key string
	// Place says where the conditions are, for people: "CTE recent_orders".
	Place string
	// Column is the column side of the conditions as written: "o.created_at".
	Column string
	// ColumnName is the column's own name, without a table or function:
	// "created_at".
	ColumnName string
	Kind       Kind
	// Written is the period the SQL has now, for a date target, or nil if it
	// can't be put into words. The other kinds' written values are below, each
	// nil when it can't be put into words or belongs to another kind.
	Written       *Range
	WrittenText   *TextValues
	WrittenNumber *NumberRange
	WrittenBool   *BoolValue
	// WrittenGrain is the unit a time grain has now, or "" for one Glint has no
	// word for, such as hour.
	WrittenGrain Unit
	// Units are those a time grain can be given, finest first. Nil for a condition.
	Units []Unit
	// Source is the synced table column the conditions are on, when the
	// column side is just that column. It's nil otherwise, as for lower(name).
	Source *Source
	// WrittenSQL is the conditions as written, joined by AND. For a time grain,
	// it's the first date_trunc as written.
	WrittenSQL string
	// Conditions are where the conditions are. For a time grain, they're where
	// its units are, or the whole call when the unit is the function's name.
	Conditions []Span
	// typ, sure, and wrap are as in condition.
	typ  source.Type
	sure bool
	wrap string
	// args are as in truncation, one for each of a time grain's Conditions.
	args []string
}

type Result struct {
	Targets []Target
	// Unreadable says why no targets could be looked for, if they couldn't.
	Unreadable string
	// Skipped are conditions that aren't targets, with why.
	Skipped []Skipped
}

// Source is a column of a table in the synced schema.
type Source struct {
	Table  Table
	Column string
}

// Table names a table in the synced schema.
type Table struct{ Schema, Name string }

// Tables holds the synced schema's column types, by table and then column, as
// the schema has them. It is used to tell which columns hold times. It may be
// nil. BigQuery's tables are also there with their project before the dataset,
// as in "my-project.shop", since SQL can name them either way. For
// ClickHouse, an entry with a schema and no name says which database SQL means
// when it names a table on its own.
type Tables map[Table]map[string]string

// home is that database, or "".
func (t Tables) home() string {
	for table := range t {
		if table.Name == "" {
			return table.Schema
		}
	}
	return ""
}

// Warm loads the parser, which takes a moment the first time.
func Warm() { _, _ = pgquery.Parse("SELECT 1") }

// Find lists the conditions in sql that a filter can change, and its time
// grains. MongoDB's are read as in UTC: FindMongo takes the connection's time zone.
func Find(dialect Dialect, sql string, tables Tables) Result {
	switch dialect {
	case BigQuery:
		return findGoogle(sql, tables)
	case ClickHouse:
		return findClickHouse(sql, tables)
	case Mongo:
		return FindMongo(sql, tables, "UTC")
	}
	q, reason := read(sql)
	if q == nil {
		return Result{Unreadable: reason}
	}
	f := &finder{query: q, tables: tables}
	f.selectStmt(q.stmt, scope{key: "main", place: "main query"})
	return Result{Targets: inOrder(f.targets)}
}

// inOrder sorts targets as they are in the SQL: the conditions, and then the
// time grains, so that a query's conditions keep their places in the list
// whatever it groups by.
func inOrder(targets []Target) []Target {
	slices.SortStableFunc(targets, func(a, b Target) int {
		if grain := cmp.Compare(btoi(a.Kind == Grain), btoi(b.Kind == Grain)); grain != 0 {
			return grain
		}
		return cmp.Compare(a.Conditions[0].Start, b.Conditions[0].Start)
	})
	return targets
}

func btoi(b bool) int {
	if b {
		return 1
	}
	return 0
}

// query is Postgres's SQL that filters can work with: one SELECT, parsed and scanned.
type query struct {
	sql    string
	stmt   *pg.SelectStmt
	tokens []*pg.ScanToken // without comments
}

// read parses sql. It returns nil and why when filters can't work with it, or
// nil and "" when there is no statement.
func read(sql string) (*query, string) {
	tree, err := pgquery.Parse(sql)
	if err != nil {
		return nil, "Glint couldn't read this SQL: " + err.Error() + "."
	}
	switch len(tree.Stmts) {
	case 0:
		return nil, ""
	case 1:
	default:
		return nil, "Filters only work with a single statement."
	}
	stmt := tree.Stmts[0].Stmt.GetSelectStmt()
	if stmt == nil {
		return nil, "Only SELECT queries can have filters."
	}
	usesParams := false
	walk(stmt.ProtoReflect(), func(m message) bool {
		if _, ok := m.Interface().(*pg.ParamRef); ok {
			usesParams = true
		}
		return !usesParams
	})
	if usesParams {
		return nil, "This SQL already uses parameters such as $1, so Glint can't add filters to it."
	}
	scan, err := pgquery.Scan(sql)
	if err != nil {
		return nil, "Glint couldn't read this SQL: " + err.Error() + "."
	}
	q := &query{sql: sql, stmt: stmt}
	for _, t := range scan.Tokens {
		if t.Token != pg.Token_SQL_COMMENT && t.Token != pg.Token_C_COMMENT {
			q.tokens = append(q.tokens, t)
		}
	}
	return q, ""
}

// line is the line that byte offset at is on, counted from 1.
func (q *query) line(at int) int { return strings.Count(q.sql[:at], "\n") + 1 }
