package filters

import (
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	pg "github.com/pganalyze/pg_query_go/v6"
	pgquery "github.com/wasilibs/go-pgquery"
	"google.golang.org/protobuf/reflect/protoreflect"

	"github.com/falsaffa/glint/backend/internal/googlesql"
)

// This file reads which tables some SQL uses, and whether it has a condition,
// however that is written: spacing, capitals, aliases, and the order of
// conditions joined by AND don't matter.

// Reading is what some SQL reads.
type Reading struct {
	// Tables are those in the synced schema, each once.
	Tables []Table
	// groups are the conditions that hold together, such as those of one
	// SELECT's WHERE and joins, each written in one way.
	groups []map[string]bool
}

// Condition is a condition on a table, such as a segment's. Each of its parts,
// which AND joins, is written in one way.
type Condition []string

// Has says whether every part of c holds in some place in the SQL.
func (r Reading) Has(c Condition) bool {
	return slices.ContainsFunc(r.groups, func(group map[string]bool) bool {
		return !slices.ContainsFunc(c, func(part string) bool { return !group[part] })
	})
}

// Equal says whether two conditions are the same, in whatever order.
func (c Condition) Equal(o Condition) bool {
	a, b := slices.Clone(c), slices.Clone(o)
	slices.Sort(a)
	slices.Sort(b)
	return slices.Equal(slices.Compact(a), slices.Compact(b))
}

// short leaves out the project that a BigQuery table can be named with. The
// synced schema has one project's tables, and a dataset's name has no dots.
func (t Table) short() Table {
	return Table{Schema: t.Schema[strings.LastIndexByte(t.Schema, '.')+1:], Name: t.Name}
}

func (r *Reading) uses(t Table) {
	t = t.short()
	if !slices.Contains(r.Tables, t) {
		r.Tables = append(r.Tables, t)
	}
}

func (r *Reading) group(parts []string) {
	if len(parts) == 0 {
		return
	}
	group := map[string]bool{}
	for _, p := range parts {
		group[p] = true
	}
	r.groups = append(r.groups, group)
}

// Read finds what sql reads. It reports false for SQL it can't read.
func Read(dialect Dialect, sql string, tables Tables) (Reading, bool) {
	if dialect == ClickHouse {
		return readClickHouse(sql, tables)
	}
	if dialect == BigQuery {
		root, err := googlesql.Tree(sql)
		if err != nil {
			return Reading{}, false
		}
		r := &googleReader{sql: sql, find: &googleFinder{sql: sql, tables: tables}}
		r.visit(root, &googleLevel{})
		return r.Reading, true
	}
	tree, err := pgquery.Parse(sql)
	if err != nil {
		return Reading{}, false
	}
	r := &pgReader{find: &finder{tables: tables}}
	for _, stmt := range tree.Stmts {
		r.visit(stmt.ProtoReflect(), &level{})
	}
	return r.Reading, true
}

// ErrNotCondition means the text is more than a condition.
var ErrNotCondition = errors.New("this is more than a condition")

// QuoteTable names a table in SQL. Names can't have backticks in BigQuery.
func QuoteTable(dialect Dialect, t Table) string {
	if dialect == BigQuery {
		return "`" + strings.NewReplacer("`", "", `\`, "").Replace(t.Schema+"."+t.Name) + "`"
	}
	quote := func(name string) string {
		if dialect == ClickHouse {
			// It also reads backslashes in names.
			name = strings.ReplaceAll(name, `\`, `\\`)
		}
		return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
	}
	return quote(t.Schema) + "." + quote(t.Name)
}

// ConditionSQL is what goes around a condition that ReadCondition accepts. Its
// line breaks keep a comment in the condition from hiding what follows.
func ConditionSQL(condition string) string { return "(\n" + condition + "\n)" }

// ReadCondition reads a condition on a table. Its errors are ErrNotCondition, or
// what the parser says. Nothing but one condition is accepted, so it's safe in
// ConditionSQL.
func ReadCondition(dialect Dialect, t Table, condition string, tables Tables) (Condition, error) {
	if dialect == ClickHouse {
		return readClickHouseCondition(t, condition, tables)
	}
	sql := "SELECT 1 FROM " + QuoteTable(dialect, t) + " WHERE " + ConditionSQL(condition)
	if dialect == BigQuery {
		return readGoogleCondition(sql, tables)
	}
	tree, err := pgquery.Parse(sql)
	if err != nil {
		return nil, err
	}
	if len(tree.Stmts) != 1 {
		return nil, ErrNotCondition
	}
	stmt := tree.Stmts[0].Stmt.GetSelectStmt()
	if stmt == nil {
		return nil, ErrNotCondition
	}
	allowed := map[protoreflect.Name]bool{"target_list": true, "from_clause": true, "where_clause": true, "limit_option": true, "op": true}
	more := false
	stmt.ProtoReflect().Range(func(fd protoreflect.FieldDescriptor, _ protoreflect.Value) bool {
		more = more || !allowed[fd.Name()]
		return true
	})
	params := contains(tree.Stmts[0].Stmt, func(m any) bool { _, ok := m.(*pg.ParamRef); return ok })
	if more || params || stmt.WhereClause == nil || stmt.Op != pg.SetOperation_SETOP_NONE {
		return nil, ErrNotCondition
	}
	r := &pgReader{find: &finder{tables: tables}}
	return r.parts(stmt.WhereClause, (&level{}).inside(stmt)), nil
}

// level is one SELECT, inside another.
type level struct {
	scope
	up *level
}

// inside is the level of a SELECT in l.
func (l *level) inside(stmt *pg.SelectStmt) *level {
	in := &level{up: l, scope: scope{ctes: maps.Clone(l.ctes)}}
	if in.ctes == nil {
		in.ctes = map[string]bool{}
	}
	for _, n := range stmt.GetWithClause().GetCtes() {
		in.ctes[n.GetCommonTableExpr().GetCtename()] = true
	}
	for _, item := range stmt.FromClause {
		in.tables = append(in.tables, rangeVars(item)...)
	}
	return in
}

type pgReader struct {
	Reading
	find *finder
}

// visit reads everything under m, which is in a SELECT.
func (r *pgReader) visit(m message, in *level) {
	switch n := m.Interface().(type) {
	case *pg.SelectStmt:
		in = in.inside(n)
		var parts []string
		for _, clause := range append(joinQuals(n.FromClause), n.WhereClause, n.HavingClause) {
			parts = append(parts, r.parts(clause, in)...)
		}
		r.group(parts)
	case *pg.RangeVar:
		if t, _, ok := r.find.lookup(in.scope, n); ok {
			r.uses(t)
		}
	case *pg.FuncCall:
		// count(*) FILTER (WHERE …)
		r.group(r.parts(n.AggFilter, in))
	case *pg.CaseWhen:
		r.group(r.parts(n.Expr, in))
	}
	eachChild(m, func(_ protoreflect.FieldDescriptor, child message) { r.visit(child, in) })
}

// eachChild calls visit for every message in m, in the order of its fields.
func eachChild(m message, visit func(protoreflect.FieldDescriptor, message)) {
	fields := m.Descriptor().Fields()
	for i := range fields.Len() {
		fd := fields.Get(i)
		switch {
		case fd.IsMap() || fd.Message() == nil || !m.Has(fd):
		case fd.IsList():
			list := m.Get(fd).List()
			for j := range list.Len() {
				visit(fd, list.Get(j).Message())
			}
		default:
			visit(fd, m.Get(fd).Message())
		}
	}
}

// parts writes each of the conditions that AND joins.
func (r *pgReader) parts(node *pg.Node, in *level) []string {
	if node == nil {
		return nil
	}
	if and := node.GetBoolExpr(); and != nil && and.Boolop == pg.BoolExprType_AND_EXPR {
		var out []string
		for _, arg := range and.Args {
			out = append(out, r.parts(arg, in)...)
		}
		return out
	}
	return []string{r.write(node.ProtoReflect(), in)}
}

// write writes an expression in one way, whatever its spacing, aliases, or order.
func (r *pgReader) write(m message, in *level) string {
	switch n := m.Interface().(type) {
	case *pg.Node:
		var out string
		eachChild(m, func(_ protoreflect.FieldDescriptor, child message) { out = r.write(child, in) })
		return out
	case *pg.ColumnRef:
		return r.column(n, in)
	case *pg.RangeVar:
		if t, _, ok := r.find.lookup(in.scope, n); ok {
			return "table " + t.Schema + "." + t.Name
		}
		return "table " + n.Relname
	case *pg.SelectStmt:
		in = in.inside(n)
	case *pg.BoolExpr:
		if n.Boolop != pg.BoolExprType_NOT_EXPR {
			var args []string
			for _, arg := range n.Args {
				args = append(args, r.write(arg.ProtoReflect(), in))
			}
			slices.Sort(args)
			return n.Boolop.String() + "(" + strings.Join(args, ",") + ")"
		}
	case *pg.A_Expr:
		if n.Kind == pg.A_Expr_Kind_AEXPR_OP && len(n.Name) == 1 && n.Lexpr != nil {
			return compared(n.Name[0].GetString_().GetSval(), r.write(n.Lexpr.ProtoReflect(), in), r.write(n.Rexpr.ProtoReflect(), in))
		}
	}
	var out []string
	fields := m.Descriptor().Fields()
	for i := range fields.Len() {
		fd := fields.Get(i)
		name := string(fd.Name())
		// Where it is in the SQL doesn't matter.
		if !m.Has(fd) || strings.Contains(name, "location") || strings.Contains(name, "list_start") || strings.Contains(name, "list_end") {
			continue
		}
		var values []string
		value := func(v protoreflect.Value) {
			if fd.Message() != nil {
				values = append(values, r.write(v.Message(), in))
			} else {
				values = append(values, fmt.Sprintf("%q", fmt.Sprint(v.Interface())))
			}
		}
		if fd.IsList() {
			for j := range m.Get(fd).List().Len() {
				value(m.Get(fd).List().Get(j))
			}
		} else {
			value(m.Get(fd))
		}
		out = append(out, name+":"+strings.Join(values, ","))
	}
	return string(m.Descriptor().Name()) + "(" + strings.Join(out, ";") + ")"
}

// compared writes a comparison so that either side can come first.
func compared(op, left, right string) string {
	switch op {
	case ">", ">=":
		op, left, right = strings.Replace(op, ">", "<", 1), right, left
	case "=", "<>", "!=":
		if op == "!=" {
			op = "<>"
		}
		if right < left {
			left, right = right, left
		}
	}
	return "(" + left + " " + op + " " + right + ")"
}

// column names a column by its table, whatever that is called here. One whose
// table isn't known goes by its own name.
func (r *pgReader) column(ref *pg.ColumnRef, in *level) string {
	for l := in; l != nil; l = l.up {
		if t, column, _, ok := r.find.resolve(l.scope, ref); ok {
			return "column " + t.Schema + "." + t.Name + "." + column
		}
	}
	last := ref.Fields[len(ref.Fields)-1]
	if last.GetAStar() != nil {
		return "column *"
	}
	return "column " + last.GetString_().GetSval()
}

// googleLevel is one SELECT, inside another.
type googleLevel struct {
	googleScope
	up *googleLevel
}

type googleReader struct {
	Reading
	sql  string
	find *googleFinder
}

func readGoogleCondition(sql string, tables Tables) (Condition, error) {
	root, err := googlesql.Tree(sql)
	if err != nil {
		return nil, err
	}
	q := root.Child("Query")
	if root.Kind != "QueryStatement" || q == nil || len(q.Children) != 1 || q.Children[0].Kind != "Select" {
		return nil, ErrNotCondition
	}
	sel := q.Children[0]
	var where *node
	for _, c := range sel.Children {
		switch c.Kind {
		case "SelectList", "FromClause":
		case "WhereClause":
			where = c
		default:
			return nil, ErrNotCondition
		}
	}
	params := false
	root.Walk(func(n *node) bool { params = params || n.Kind == "ParameterExpr"; return true })
	if where == nil || params {
		return nil, ErrNotCondition
	}
	r := &googleReader{sql: sql, find: &googleFinder{sql: sql, tables: tables}}
	return r.parts(where.Children, r.inside(sel, &googleLevel{})), nil
}

// inside is the level of a SELECT in up.
func (r *googleReader) inside(sel *node, up *googleLevel) *googleLevel {
	in := &googleLevel{up: up, googleScope: googleScope{ctes: up.ctes}}
	if from := sel.Child("FromClause"); from != nil {
		for _, item := range from.Children {
			r.find.sources(item, &in.googleScope)
		}
	}
	return in
}

func (r *googleReader) visit(n *node, in *googleLevel) {
	switch n.Kind {
	case "Query":
		if with := n.Child("WithClause"); with != nil {
			ctes := map[string]bool{}
			maps.Copy(ctes, in.ctes)
			for _, entry := range with.Children {
				if cte := entry.Child("AliasedQuery"); cte != nil {
					ctes[strings.ToLower(cte.Child("Identifier").Text)] = true
				}
			}
			in = &googleLevel{up: in.up, googleScope: googleScope{ctes: ctes, from: in.from}}
		}
	case "Select":
		in = r.inside(n, in)
		for _, t := range in.from {
			r.uses(t.table)
		}
		var parts []string
		for _, clause := range []string{"WhereClause", "Having", "Qualify"} {
			if c := n.Child(clause); c != nil {
				parts = append(parts, r.parts(c.Children, in)...)
			}
		}
		if from := n.Child("FromClause"); from != nil {
			from.Walk(func(c *node) bool {
				if c.Kind == "OnClause" {
					parts = append(parts, r.parts(c.Children, in)...)
				}
				return c.Kind != "Query" && c.Kind != "OnClause"
			})
		}
		r.group(parts)
	case "CaseNoValueExpression":
		// WHEN and THEN take turns, and a last one is ELSE.
		for i := 0; i+1 < len(n.Children); i += 2 {
			r.group(r.parts(n.Children[i:i+1], in))
		}
	case "FunctionCall":
		if name := functionName(n); (name == "COUNTIF" || name == "IF") && len(n.Children) > 1 {
			r.group(r.parts(n.Children[1:2], in))
		}
	}
	for _, c := range n.Children {
		r.visit(c, in)
	}
}

func (r *googleReader) parts(nodes []*node, in *googleLevel) []string {
	var out []string
	for _, n := range nodes {
		if n.Kind == "AndExpr" {
			out = append(out, r.parts(n.Children, in)...)
		} else {
			out = append(out, r.write(n, in))
		}
	}
	return out
}

func (r *googleReader) write(n *node, in *googleLevel) string {
	children := n.Children
	head := n.Kind
	switch n.Kind {
	case "PathExpression":
		return r.column(pathNames(n), in)
	case "TablePathExpression":
		if path := n.Child("PathExpression"); path != nil {
			names := tablePath(path)
			if last := len(names) - 1; last > 0 {
				if t, _, ok := r.find.lookup(Table{Schema: strings.Join(names[:last], "."), Name: names[last]}); ok {
					t = t.short()
					return "table " + t.Schema + "." + t.Name
				}
			}
			return "table " + strings.ToLower(strings.Join(names, "."))
		}
	case "Select":
		in = r.inside(n, in)
	case "FunctionCall":
		head += " " + functionName(n)
		children = children[1:]
	case "BinaryExpression":
		if !n.Not && len(children) == 2 {
			return compared(n.Op, r.write(children[0], in), r.write(children[1], in))
		}
	}
	var out []string
	for _, c := range children {
		out = append(out, r.write(c, in))
	}
	if n.Kind == "AndExpr" || n.Kind == "OrExpr" {
		slices.Sort(out)
	}
	text := n.Text
	switch {
	case n.Kind == "Identifier":
		text = strings.ToLower(text)
	case text == "" && len(n.Children) == 0 && n.Kind != "StringLiteral":
		text = strings.ToUpper(r.sql[n.Start:n.End])
	}
	return fmt.Sprintf("%s(%q;%s;%s;%t;%s)", head, text, strings.ToUpper(n.Type), n.Op, n.Not, strings.Join(out, ","))
}

// column names a column by its table, as pgReader's does. A field of a record
// is named after its column.
func (r *googleReader) column(names []string, in *googleLevel) string {
	for i := range names {
		names[i] = strings.ToLower(names[i])
	}
	for l := in; l != nil; l = l.up {
		for _, t := range l.from {
			if rest := names[1:]; len(rest) > 0 && t.alias == names[0] {
				table := t.table.short()
				return "column " + table.Schema + "." + table.Name + "." + strings.Join(rest, ".")
			}
		}
		var found []Table
		for _, t := range l.from {
			if _, ok := t.columns[names[0]]; ok {
				found = append(found, t.table.short())
			}
		}
		if len(found) == 1 {
			return "column " + found[0].Schema + "." + found[0].Name + "." + strings.Join(names, ".")
		}
	}
	return "column " + names[len(names)-1]
}
