package filters

import (
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"

	ch "github.com/AfterShip/clickhouse-sql-parser/parser"

	"github.com/falsaffa/glint/backend/internal/clickhousesql"
)

// This file reads which tables ClickHouse's SQL uses, and whether it has a
// condition, by the same rules as reads.go does for Postgres's.

type clickHouseReader struct {
	Reading
	find *clickHouseFinder
	// left is how many more expressions it writes. SQL can give names to other
	// names, each several times, which would never end.
	left int
}

func newClickHouseReader(q *clickhousesql.Query, tables Tables) *clickHouseReader {
	return &clickHouseReader{find: &clickHouseFinder{Query: q, tables: tables, home: tables.home()}, left: 200_000}
}

func readClickHouse(sql string, tables Tables) (Reading, bool) {
	q, err := clickhousesql.Read(sql)
	if err != nil || hasFilterClause(q.Tokens) {
		return Reading{}, false
	}
	r := newClickHouseReader(q, tables)
	r.find.each = r.selects
	for _, statement := range q.Statements {
		if query, ok := statement.(*ch.SelectQuery); ok {
			r.find.query(query, clickHouseScope{key: "main"})
		}
	}
	return r.Reading, r.left >= 0
}

// hasFilterClause reports whether SQL has count() FILTER (WHERE …). The parser
// doesn't get to see it, so a condition in one would seem to be missing.
func hasFilterClause(tokens []clickhousesql.Token) bool {
	for i := range tokens[:max(0, len(tokens)-2)] {
		if tokens[i].Is("FILTER") && tokens[i+1].Text == "(" && tokens[i+2].Is("WHERE") {
			return true
		}
	}
	return false
}

func (r *clickHouseReader) selects(q *ch.SelectQuery, ons []clickHouseOn, sc clickHouseScope) {
	for _, t := range sc.from {
		r.uses(t.table)
	}
	var parts []string
	if q.Prewhere != nil {
		parts = append(parts, r.parts(q.Prewhere.Expr, sc)...)
	}
	if q.Where != nil {
		parts = append(parts, r.parts(q.Where.Expr, sc)...)
	}
	if q.Having != nil {
		parts = append(parts, r.parts(q.Having.Expr, sc)...)
	}
	if q.Qualify != nil {
		parts = append(parts, r.parts(q.Qualify.Expr, sc)...)
	}
	for _, on := range ons {
		parts = append(parts, r.parts(on.clause.Expr, sc)...)
	}
	r.group(parts)
	clickhousesql.Walk(q, func(e ch.Expr) bool {
		switch n := e.(type) {
		case *ch.SelectQuery:
			// The others are read on their own.
			return n == q
		case *ch.TernaryOperation:
			r.group(r.parts(n.Condition, sc))
		case *ch.CaseExpr:
			for _, when := range n.Whens {
				if n.Expr == nil {
					r.group(r.parts(when.When, sc))
				}
			}
		case *ch.FunctionExpr:
			name, args := nameOf(n), argsOf(n)
			switch {
			case len(args) == 0:
			case name == "if":
				r.group(r.parts(args[0], sc))
			case name == "multiif":
				for i := 0; i+1 < len(args); i += 2 {
					r.group(r.parts(args[i], sc))
				}
			// countIf(paid), sumIf(total, paid), and the same for every other.
			case strings.HasSuffix(name, "if"):
				r.group(r.parts(args[len(args)-1], sc))
			}
		}
		return true
	})
}

// readClickHouseCondition is ReadCondition for ClickHouse.
func readClickHouseCondition(t Table, condition string, tables Tables) (Condition, error) {
	// Nothing in it may close the parenthesis around it, or hide it in a comment.
	depth, tokens := 0, clickhousesql.Tokens(condition)
	for _, token := range tokens {
		if depth += token.Nesting(); depth < 0 {
			return nil, ErrNotCondition
		}
	}
	if len(tokens) == 0 || depth != 0 || hasFilterClause(tokens) {
		return nil, ErrNotCondition
	}
	// The condition starts on the first line, so that a message has the right one.
	q, err := clickhousesql.Read("SELECT 1 FROM " + QuoteTable(ClickHouse, t) + " WHERE (" + condition + "\n)")
	if err != nil {
		return nil, fmt.Errorf("there's %w that it doesn't know", err)
	}
	if n := len(q.Tokens); len(q.Statements) != 1 || q.Tokens[n-1].Text != ")" || q.Tokens[n-1].Start != len(q.SQL)-1 {
		return nil, ErrNotCondition
	}
	query, ok := q.Statements[0].(*ch.SelectQuery)
	if !ok || query.Where == nil {
		return nil, ErrNotCondition
	}
	fields := reflect.ValueOf(query).Elem()
	for i := range fields.NumField() {
		switch name := fields.Type().Field(i).Name; name {
		case "SelectItems", "From", "Where":
		default:
			if v := fields.Field(i); (v.Kind() == reflect.Pointer || v.Kind() == reflect.Slice || v.Kind() == reflect.Bool) && !v.IsZero() {
				return nil, ErrNotCondition
			}
		}
	}
	var params, named bool
	clickhousesql.Walk(query.Where, func(e ch.Expr) bool {
		switch e.(type) {
		case *ch.QueryParam, *ch.PlaceHolder, *ch.TypedPlaceholder:
			params = true
		}
		return true
	})
	// ClickHouse lets a condition have a name, but a subquery's can stay.
	clickhousesql.Walk(query.Where, func(e ch.Expr) bool {
		switch n := e.(type) {
		case *ch.SelectQuery:
			return false
		case *ch.AliasExpr:
			named = true
		case *ch.ColumnExpr:
			named = named || n.Alias != nil
		}
		return true
	})
	if params || named {
		return nil, ErrNotCondition
	}
	r := newClickHouseReader(q, tables)
	sc, _, _, _ := r.find.open(query, clickHouseScope{})
	parts := r.parts(query.Where.Expr, sc)
	if r.left < 0 {
		return nil, errors.New("there's more in it than Glint reads")
	}
	return parts, nil
}

// unnamed is an expression without parentheses, or the name it's given.
func unnamed(e ch.Expr) ch.Expr {
	for {
		switch n := clickhousesql.Bare(e).(type) {
		case *ch.ColumnExpr:
			e = n.Expr
		case *ch.AliasExpr:
			e = n.Expr
		default:
			return n
		}
	}
}

// parts writes each of the conditions that AND joins.
func (r *clickHouseReader) parts(e ch.Expr, sc clickHouseScope) []string {
	if b, ok := unnamed(e).(*ch.BinaryOperation); ok && strings.EqualFold(string(b.Operation), "AND") {
		return append(r.parts(b.LeftExpr, sc), r.parts(b.RightExpr, sc)...)
	}
	return []string{r.write(e, sc)}
}

// either writes each of what OR joins.
func (r *clickHouseReader) either(e ch.Expr, sc clickHouseScope) []string {
	if b, ok := unnamed(e).(*ch.BinaryOperation); ok && strings.EqualFold(string(b.Operation), "OR") {
		return append(r.either(b.LeftExpr, sc), r.either(b.RightExpr, sc)...)
	}
	return []string{r.write(e, sc)}
}

// write writes an expression in one way, whatever its spacing, aliases, or order.
func (r *clickHouseReader) write(e ch.Expr, sc clickHouseScope) string {
	if r.left--; r.left < 0 {
		return ""
	}
	e = unnamed(e)
	if e == nil || reflect.ValueOf(e).IsZero() {
		return ""
	}
	if names := namesOf(e); names != nil {
		return r.column(names, sc)
	}
	switch n := e.(type) {
	case *ch.Ident:
		return strings.ToLower(n.Name)
	case *ch.StringLiteral:
		return fmt.Sprintf("text %q", r.find.text(n))
	case *ch.NumberLiteral:
		return "number " + strings.ToLower(n.Literal)
	case *ch.IntervalExpr:
		return "interval " + r.write(n.Expr, sc) + " " + strings.TrimSuffix(strings.ToLower(n.Unit.Name), "s")
	case *ch.TableIdentifier:
		return "table " + r.table(n)
	case *ch.SelectQuery:
		sc, _ = sc.withs(n)
		sc, _, _, _ = r.find.open(n, sc)
	case *ch.CastExpr:
		return "cast(" + r.write(n.Expr, sc) + " as " + strings.ToLower(r.find.typeText(n.AsType)) + ")"
	case *ch.FunctionExpr:
		var args []string
		for _, arg := range everyArg(n) {
			args = append(args, r.write(arg, sc))
		}
		return nameOf(n) + "(" + strings.Join(args, ",") + ")"
	case *ch.UnaryExpr:
		return strings.ToUpper(string(n.Kind)) + "(" + r.write(n.Expr, sc) + ")"
	case *ch.BinaryOperation:
		switch op := strings.ToUpper(string(n.Operation)); op {
		case "AND", "OR":
			parts := r.parts
			if op == "OR" {
				parts = r.either
			}
			all := parts(n, sc)
			slices.Sort(all)
			return op + "(" + strings.Join(all, ",") + ")"
		case "::":
			return "cast(" + r.write(n.LeftExpr, sc) + " as " + strings.ToLower(r.find.typeText(n.RightExpr)) + ")"
		case "==":
			return compared("=", r.write(n.LeftExpr, sc), r.write(n.RightExpr, sc))
		default:
			return compared(op, r.write(n.LeftExpr, sc), r.write(n.RightExpr, sc))
		}
	}
	return r.fields(reflect.ValueOf(e), sc)
}

// fields writes the parts of what write has no other way for.
func (r *clickHouseReader) fields(v reflect.Value, sc clickHouseScope) string {
	switch v.Kind() {
	case reflect.Interface, reflect.Pointer:
		if v.IsNil() {
			return ""
		}
		return r.fields(v.Elem(), sc)
	case reflect.String:
		return strings.ToUpper(v.String())
	case reflect.Bool:
		return fmt.Sprint(v.Bool())
	case reflect.Slice:
		var out []string
		for i := range v.Len() {
			out = append(out, r.part(v.Index(i), sc))
		}
		return strings.Join(out, ",")
	case reflect.Struct:
		out := []string{v.Type().Name()}
		for i := range v.NumField() {
			// Where it is in the SQL doesn't matter, nor do parentheses.
			if name := v.Type().Field(i).Name; !v.Field(i).IsZero() && !strings.HasSuffix(name, "Pos") && !strings.HasSuffix(name, "End") && !strings.HasPrefix(name, "HasParen") {
				out = append(out, name+":"+r.part(v.Field(i), sc))
			}
		}
		return "(" + strings.Join(out, ";") + ")"
	}
	return ""
}

func (r *clickHouseReader) part(v reflect.Value, sc clickHouseScope) string {
	if e, ok := v.Interface().(ch.Expr); ok && (v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface) && !v.IsNil() {
		return r.write(e, sc)
	}
	return r.fields(v, sc)
}

func (r *clickHouseReader) table(n *ch.TableIdentifier) string {
	schema := r.find.home
	if n.Database != nil {
		schema = n.Database.Name
	}
	return schema + "." + n.Table.Name
}

// column names a column by its table, whatever that is called here. One whose
// table isn't known goes by its own name, and a name that's given to something
// goes by that.
func (r *clickHouseReader) column(names []string, sc clickHouseScope) string {
	if e, isGiven := sc.givenTo(names); isGiven && e != nil && len(sc.inside) < maxNames {
		if same := namesOf(e); same == nil || same[len(same)-1] != names[0] {
			return r.write(e, sc.within(names[0]))
		}
		names = namesOf(e)
	}
	if t, _, ok := sc.resolve(names); ok {
		return "column " + t.table.Schema + "." + t.table.Name + "." + t.columnOf(names)
	}
	return "column " + names[len(names)-1]
}
