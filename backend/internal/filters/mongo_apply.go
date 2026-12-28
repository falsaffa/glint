package filters

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/falsaffa/glint/backend/internal/pipeline"
	"github.com/falsaffa/glint/backend/internal/source"
)

// applyMongo rewrites a MongoDB query so the targets named in values use the
// values. A target's first condition takes the new one, and its others go:
// in a query document, the field goes, and in $expr, the comparison becomes
// true. The rest of the query keeps its values and the order of its keys.
//
// Values become placeholders, {"$glintParam": 1}, which source/mongodb fills
// in with typed values after reading the query, so no value is ever read as
// part of the query. In $expr, a placeholder is in $literal, so a value that
// starts with $ isn't a field.
func applyMongo(text string, tables Tables, values []Value, now time.Time, loc *time.Location) (Applied, error) {
	found, q := findMongo(text, tables, loc.String())
	if found.Unreadable != "" {
		return Applied{}, &Error{Message: found.Unreadable}
	}
	if q == nil {
		return Applied{}, failf("There's no query to filter.")
	}
	uses, err := matchValues(values, found.Targets, "query", now, loc)
	if err != nil {
		return Applied{}, err
	}
	e := mongoEdits{fields: map[int]*string{}, exprs: map[int]string{}}
	var params []Param
	for _, u := range uses {
		if u.kind == Grain {
			for _, span := range u.target.Conditions {
				e.exprs[span.Start] = grainArgs(text, q.truncs[span.Start], u.value.Grain)
			}
			continue
		}
		add := func(p Param) string {
			p.filter = u.value.filterName()
			p.Type = mongoParamType(p, u.target)
			params = append(params, p)
			return fmt.Sprintf(`{%q: %d}`, placeholder, len(params))
		}
		for i, span := range u.target.Conditions {
			inExpr := q.inExpr[span.Start]
			switch {
			case i > 0 || !u.hasKind:
				if inExpr {
					e.exprs[span.Start] = "true"
				} else {
					e.fields[span.Start] = nil
				}
			case inExpr:
				e.exprs[span.Start] = exprCondition(u, add)
			default:
				// All time has no condition, and an empty one would equal {}.
				if condition := matchCondition(u, add); condition != "" {
					e.fields[span.Start] = &condition
				} else {
					e.fields[span.Start] = nil
				}
			}
		}
	}
	out := text[:q.root.Start] + e.render(text, q.root) + text[q.root.End:]
	if _, err := pipeline.Read(out); err != nil {
		return Applied{}, failf("Glint couldn't apply the filters to this query.")
	}
	return Applied{SQL: out, Params: params}, nil
}

// mongoParamType is what to send a value as: a BSON date for any time, and
// for a number, the field's own type, or the written value's.
func mongoParamType(p Param, t Target) source.Type {
	switch p.kind {
	case textList:
		return source.Text
	case boolean:
		return source.Bool
	case number:
		switch t.typ {
		case source.Int64, source.Float64, source.Decimal:
			if t.typ == source.Int64 && !wholeNumber.MatchString(strings.TrimSpace(p.number)) {
				// A whole field compared with 9.5 is a fair question in MongoDB.
				return source.Float64
			}
			return t.typ
		}
		if wholeNumber.MatchString(strings.TrimSpace(p.number)) {
			return source.Int64
		}
		return source.Float64
	}
	return source.Moment
}

// matchCondition is a field's new value in a query document, such as
// {"$gte": {"$glintParam": 1}, "$lt": {"$glintParam": 2}}, or "" for none.
func matchCondition(u use, add func(Param) string) string {
	v := u.value
	var ops []string
	op := func(name, value string) { ops = append(ops, fmt.Sprintf("%q: %s", name, value)) }
	switch u.kind {
	case Text:
		list := add(Param{kind: textList, list: v.Text.Values})
		if v.Text.Negated {
			// $nin keeps documents without the field, and SQL's NOT IN leaves out nulls.
			op("$nin", list)
			op("$ne", "null")
		} else {
			op("$in", list)
		}
	case Number:
		numberOps(v.Number, add, op)
	case Boolean:
		p := add(Param{kind: boolean, boolean: v.Bool.Value})
		if v.Bool.OrEmpty {
			op("$in", "["+p+", null]")
		} else {
			op("$eq", p)
		}
	default:
		if u.from != nil {
			op(map[bool]string{true: "$gte", false: "$gt"}[u.from.inclusive], add(u.from.param))
		}
		if u.to != nil {
			op(map[bool]string{true: "$lte", false: "$lt"}[u.to.inclusive], add(u.to.param))
		}
	}
	if len(ops) == 0 {
		return ""
	}
	return "{" + strings.Join(ops, ", ") + "}"
}

func numberOps(r *NumberRange, add func(Param) string, op func(name, value string)) {
	if r.equals() {
		op("$eq", add(Param{kind: number, number: r.From.Value}))
		return
	}
	if b := r.From; b != nil {
		op(map[bool]string{true: "$gte", false: "$gt"}[b.Inclusive], add(Param{kind: number, number: b.Value}))
	}
	if b := r.To; b != nil {
		op(map[bool]string{true: "$lte", false: "$lt"}[b.Inclusive], add(Param{kind: number, number: b.Value}))
	}
}

// exprCondition is a comparison's new expression in $expr. $expr compares
// values of any type, and a missing field as less than any, so the
// expression also checks the field's type: a filter then means what it
// means in a query document, and on SQL.
func exprCondition(u use, add func(Param) string) string {
	v := u.value
	field, _ := json.Marshal("$" + u.target.Column)
	f := string(field)
	literal := func(p Param) string { return `{"$literal": ` + add(p) + `}` }
	var parts []string
	compare := func(name, value string) { parts = append(parts, fmt.Sprintf(`{%q: [%s, %s]}`, name, f, value)) }
	isType := func(name string) { parts = append(parts, fmt.Sprintf(`{"$eq": [{"$type": %s}, %q]}`, f, name)) }
	switch u.kind {
	case Text:
		isType("string")
		in := fmt.Sprintf(`{"$in": [%s, %s]}`, f, literal(Param{kind: textList, list: v.Text.Values}))
		if v.Text.Negated {
			in = `{"$not": [` + in + `]}`
		}
		parts = append(parts, in)
	case Number:
		parts = append(parts, fmt.Sprintf(`{"$isNumber": %s}`, f))
		numberOps(v.Number, func(p Param) string { return literal(p) }, compare)
	case Boolean:
		p := literal(Param{kind: boolean, boolean: v.Bool.Value})
		if v.Bool.OrEmpty {
			// A missing field is null to $ifNull.
			parts = append(parts, fmt.Sprintf(`{"$in": [{"$ifNull": [%s, null]}, [%s, null]]}`, f, p))
		} else {
			isType("bool")
			compare("$eq", p)
		}
	default:
		if u.from == nil && u.to == nil {
			return "true"
		}
		isType("date")
		if u.from != nil {
			compare(map[bool]string{true: "$gte", false: "$gt"}[u.from.inclusive], literal(u.from.param))
		}
		if u.to != nil {
			compare(map[bool]string{true: "$lte", false: "$lt"}[u.to.inclusive], literal(u.to.param))
		}
	}
	return `{"$and": [` + strings.Join(parts, ", ") + `]}`
}

// mongoEdits are the changes to a query: fields of query documents, by where
// their keys start, with a new value or nil to take the field out, and
// expressions, by where they start.
type mongoEdits struct {
	fields map[int]*string
	exprs  map[int]string
}

// within reports whether any edit is inside n.
func (e mongoEdits) within(n *pipeline.Node) bool {
	for at := range e.fields {
		if at >= n.Start && at < n.End {
			return true
		}
	}
	for at := range e.exprs {
		if at >= n.Start && at < n.End {
			return true
		}
	}
	return false
}

// render writes n with the edits inside it. What has none stays as written.
func (e mongoEdits) render(text string, n *pipeline.Node) string {
	if expr, ok := e.exprs[n.Start]; ok {
		return expr
	}
	if !e.within(n) {
		return text[n.Start:n.End]
	}
	var parts []string
	switch n.Kind {
	case pipeline.Object:
		for _, f := range n.Fields {
			value := e.render(text, f.Value)
			if edit, ok := e.fields[f.KeyStart]; ok {
				if edit == nil {
					continue
				}
				value = *edit
			}
			parts = append(parts, text[f.KeyStart:f.KeyEnd]+": "+value)
		}
		return "{" + strings.Join(parts, ", ") + "}"
	case pipeline.Array:
		for _, item := range n.Items {
			parts = append(parts, e.render(text, item))
		}
		return "[" + strings.Join(parts, ", ") + "]"
	}
	return text[n.Start:n.End]
}
