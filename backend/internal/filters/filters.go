// Package filters finds the time conditions in a query's SQL that a Chart
// Filter can change, such as created_at >= '2026-01-01'. It only reads SQL, with
// the PostgreSQL parser, and never connects to a database.
package filters

import (
	"cmp"
	"slices"
	"strings"

	pg "github.com/pganalyze/pg_query_go/v6"
	pgquery "github.com/wasilibs/go-pgquery"
)

type Unit string

const (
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

// Target is the time conditions on one column in one WHERE, JOIN … ON, or
// HAVING. A Chart Filter changes targets.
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
	// Written is the period the SQL has now, or nil if it can't be put into words.
	Written *Range
	// WrittenSQL is the conditions as written, joined by AND.
	WrittenSQL string
	Conditions []Span
}

type Result struct {
	Targets []Target
	// Unreadable says why no targets could be looked for, if they couldn't.
	Unreadable string
}

// Table names a table in the synced schema.
type Table struct{ Schema, Name string }

// Tables holds the synced schema's column types, by table and then column, as
// format_type writes them. It is used to tell which columns hold times. It may
// be nil.
type Tables map[Table]map[string]string

// Warm loads the parser, which takes a moment the first time.
func Warm() { _, _ = pgquery.Parse("SELECT 1") }

// Find lists the time conditions in sql that a filter can change.
func Find(sql string, tables Tables) Result {
	q, reason := read(sql)
	if q == nil {
		return Result{Unreadable: reason}
	}
	f := &finder{query: q, tables: tables}
	f.selectStmt(q.stmt, scope{key: "main", place: "main query"})
	slices.SortFunc(f.targets, func(a, b Target) int { return cmp.Compare(a.Conditions[0].Start, b.Conditions[0].Start) })
	return Result{Targets: f.targets}
}

// query is SQL that filters can work with: one SELECT, parsed and scanned.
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
