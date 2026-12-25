package filters

import (
	"cmp"
	"fmt"
	"maps"
	"slices"

	pg "github.com/pganalyze/pg_query_go/v6"
	"google.golang.org/protobuf/reflect/protoreflect"
)

type message = protoreflect.Message

// walk calls visit for m and everything under it, depth first. When visit
// returns false, walk skips what is under that message.
func walk(m message, visit func(message) bool) {
	if !visit(m) {
		return
	}
	m.Range(func(fd protoreflect.FieldDescriptor, v protoreflect.Value) bool {
		switch {
		case fd.IsMap():
		case fd.IsList() && fd.Message() != nil:
			list := v.List()
			for i := range list.Len() {
				walk(list.Get(i).Message(), visit)
			}
		case fd.Message() != nil:
			walk(v.Message(), visit)
		}
		return true
	})
}

// locations lists every position recorded under node, in bytes.
func locations(node *pg.Node) []int {
	var out []int
	walk(node.ProtoReflect(), func(m message) bool {
		if fd := m.Descriptor().Fields().ByName("location"); fd != nil && fd.Kind() == protoreflect.Int32Kind {
			if at := int(m.Get(fd).Int()); at > 0 {
				out = append(out, at)
			}
		}
		return true
	})
	return out
}

// contains reports whether anything under node is of a kind match accepts.
func contains(node *pg.Node, match func(any) bool) bool {
	found := false
	walk(node.ProtoReflect(), func(m message) bool {
		found = found || match(m.Interface())
		return !found
	})
	return found
}

// scope is one SELECT: the main query, a CTE, a part of a UNION, or a subquery.
type scope struct {
	key   string
	place string
	// ctes are the names of the CTEs this SELECT can see.
	ctes map[string]bool
	// tables are the tables in this SELECT's FROM, for finding column types.
	tables []*pg.RangeVar
}

func (s scope) child(key, place string) scope {
	if s.key != "main" {
		place = s.place + " › " + place
	}
	return scope{key: s.key + "/" + key, place: place, ctes: s.ctes}
}

type finder struct {
	*query
	tables  Tables
	targets []Target
}

func (f *finder) selectStmt(stmt *pg.SelectStmt, sc scope) {
	if with := stmt.GetWithClause(); with != nil {
		sc.ctes = maps.Clone(sc.ctes)
		if sc.ctes == nil {
			sc.ctes = map[string]bool{}
		}
		for _, n := range with.Ctes {
			sc.ctes[n.GetCommonTableExpr().GetCtename()] = true
		}
		for _, n := range with.Ctes {
			cte := n.GetCommonTableExpr()
			if sel := cte.GetCtequery().GetSelectStmt(); sel != nil {
				f.selectStmt(sel, sc.child("cte:"+cte.Ctename, "CTE "+cte.Ctename))
			}
		}
	}

	if stmt.Op != pg.SetOperation_SETOP_NONE && stmt.Op != pg.SetOperation_SET_OPERATION_UNDEFINED {
		word := map[pg.SetOperation]string{
			pg.SetOperation_SETOP_UNION: "UNION", pg.SetOperation_SETOP_INTERSECT: "INTERSECT", pg.SetOperation_SETOP_EXCEPT: "EXCEPT",
		}[stmt.Op]
		for i, part := range setParts(stmt) {
			f.selectStmt(part, sc.child(fmt.Sprintf("part:%d", i+1), fmt.Sprintf("part %d of the %s", i+1, word)))
		}
		return
	}

	for _, item := range stmt.FromClause {
		sc.tables = append(sc.tables, rangeVars(item)...)
	}
	subqueries := 0
	for _, item := range stmt.FromClause {
		f.from(item, sc, &subqueries)
	}

	f.clause(sc, "where", sc.place, stmt.WhereClause)
	f.clause(sc, "having", sc.place+", in HAVING", stmt.HavingClause)
	f.grains(stmt, sc)

	// Subqueries elsewhere, such as WHERE id IN (SELECT …), numbered in order.
	var links []*pg.SubLink
	var parts []*pg.Node
	parts = append(parts, stmt.TargetList...)
	parts = append(parts, stmt.WhereClause, stmt.HavingClause)
	parts = append(parts, stmt.GroupClause...)
	parts = append(parts, stmt.SortClause...)
	parts = append(parts, joinQuals(stmt.FromClause)...)
	for _, part := range parts {
		if part == nil {
			continue
		}
		walk(part.ProtoReflect(), func(m message) bool {
			switch n := m.Interface().(type) {
			case *pg.SubLink:
				links = append(links, n)
				return false
			case *pg.SelectStmt, *pg.RangeSubselect:
				return false
			}
			return true
		})
	}
	slices.SortFunc(links, func(a, b *pg.SubLink) int { return cmp.Compare(a.Location, b.Location) })
	for i, link := range links {
		if sel := link.GetSubselect().GetSelectStmt(); sel != nil {
			place := fmt.Sprintf("subquery on line %d", f.line(int(link.Location)))
			f.selectStmt(sel, sc.child(fmt.Sprintf("sub:%d", i+1), place))
		}
	}
}

// setParts lists the SELECTs of a UNION, INTERSECT, or EXCEPT, left to right.
func setParts(stmt *pg.SelectStmt) []*pg.SelectStmt {
	if stmt.Op == pg.SetOperation_SETOP_NONE || stmt.Op == pg.SetOperation_SET_OPERATION_UNDEFINED {
		return []*pg.SelectStmt{stmt}
	}
	return append(setParts(stmt.Larg), setParts(stmt.Rarg)...)
}

// from looks for conditions in a FROM item's joins and subqueries.
func (f *finder) from(item *pg.Node, sc scope, subqueries *int) {
	if join := item.GetJoinExpr(); join != nil {
		f.from(join.Larg, sc, subqueries)
		f.from(join.Rarg, sc, subqueries)
		name := itemName(join.Rarg)
		if name == "" {
			name = fmt.Sprintf("line %d", f.line(firstLocation(join.Rarg)))
		}
		f.clause(sc, "on:"+name, sc.place+", joining "+name, join.Quals)
		return
	}
	if sub := item.GetRangeSubselect(); sub != nil {
		sel := sub.GetSubquery().GetSelectStmt()
		if sel == nil {
			return
		}
		*subqueries++
		key := fmt.Sprintf("from:%d", *subqueries)
		place := fmt.Sprintf("subquery in FROM on line %d", f.line(firstLocation(sub.Subquery)))
		if alias := sub.GetAlias().GetAliasname(); alias != "" {
			key, place = "from:"+alias, "subquery "+alias
		}
		f.selectStmt(sel, sc.child(key, place))
	}
}

func joinQuals(items []*pg.Node) []*pg.Node {
	var out []*pg.Node
	for _, item := range items {
		if join := item.GetJoinExpr(); join != nil {
			out = append(out, join.Quals)
			out = append(out, joinQuals([]*pg.Node{join.Larg, join.Rarg})...)
		}
	}
	return out
}

// rangeVars lists the tables named in a FROM item, through its joins.
func rangeVars(item *pg.Node) []*pg.RangeVar {
	if join := item.GetJoinExpr(); join != nil {
		return append(rangeVars(join.Larg), rangeVars(join.Rarg)...)
	}
	if rv := item.GetRangeVar(); rv != nil {
		return []*pg.RangeVar{rv}
	}
	return nil
}

// itemName is how a FROM item is referred to: its alias, or its table's name.
func itemName(item *pg.Node) string {
	if rv := item.GetRangeVar(); rv != nil {
		if alias := rv.GetAlias().GetAliasname(); alias != "" {
			return alias
		}
		return rv.Relname
	}
	if sub := item.GetRangeSubselect(); sub != nil {
		return sub.GetAlias().GetAliasname()
	}
	return ""
}

func firstLocation(node *pg.Node) int {
	locs := locations(node)
	if len(locs) == 0 {
		return 0
	}
	return slices.Min(locs)
}
