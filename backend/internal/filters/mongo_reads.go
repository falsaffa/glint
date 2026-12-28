package filters

import (
	"encoding/json"
	"math/big"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/falsaffa/glint/backend/internal/pipeline"
)

// ReadMongo finds which collections a pipeline reads, and the conditions of
// the $match stages that hold on a collection's own documents: those at its
// start, before anything but sorting and limits changes them. It reports false
// for a query it can't read.
func ReadMongo(query string, tables Tables) (Reading, bool) {
	q, err := pipeline.Read(query)
	if err != nil {
		return Reading{}, false
	}
	r := &mongoReading{tables: tables}
	r.pipeline(q.Collection, q.Stages())
	return r.Reading, true
}

type mongoReading struct {
	Reading
	tables Tables
}

func (r *mongoReading) table(name string) (Table, bool) {
	for t := range r.tables {
		if t.Name == name {
			return t, true
		}
	}
	return Table{}, false
}

// keepsDocuments are the stages that leave each document as it is.
var keepsDocuments = map[string]bool{"$match": true, "$sort": true, "$limit": true, "$skip": true, "$sample": true}

// pipeline reads the stages on a collection's documents, or on documents
// Glint can't name, when collection is empty.
func (r *mongoReading) pipeline(collection string, stages []*pipeline.Node) {
	t, known := r.table(collection)
	if known {
		r.uses(t)
	}
	var parts []string
	own := known
	for _, stage := range stages {
		name, body := stage.Fields[0].Key, stage.Fields[0].Value
		if name == "$match" && own {
			parts = append(parts, mongoParts(t, body)...)
		}
		switch name {
		case "$lookup", "$graphLookup":
			from := stringOf(body.Get("from"))
			if sub := body.Get("pipeline"); sub != nil && sub.Kind == pipeline.Array {
				r.pipeline(from, sub.Items)
			} else {
				r.pipeline(from, nil)
			}
		case "$unionWith":
			if body.Kind == pipeline.String {
				r.pipeline(body.Text, nil)
			} else if sub := body.Get("pipeline"); sub != nil && sub.Kind == pipeline.Array {
				r.pipeline(stringOf(body.Get("coll")), sub.Items)
			} else {
				r.pipeline(stringOf(body.Get("coll")), nil)
			}
		case "$facet":
			// Each branch starts from the documents here, which are the
			// collection's own only while nothing has changed them.
			for _, branch := range body.Fields {
				if branch.Value.Kind == pipeline.Array {
					from := ""
					if own {
						from = collection
					}
					r.pipeline(from, branch.Value.Items)
				}
			}
		}
		own = own && keepsDocuments[name]
	}
	r.group(parts)
}

func stringOf(n *pipeline.Node) string {
	if n != nil && n.Kind == pipeline.String {
		return n.Text
	}
	return ""
}

// mongoParts are a $match document's conditions, each written in one way,
// with its collection, so that another's never counts. Those of an $and are
// conditions of their own.
func mongoParts(t Table, doc *pipeline.Node) []string {
	if doc.Kind != pipeline.Object {
		return nil
	}
	var parts []string
	for _, f := range doc.Fields {
		if f.Key == "$and" && f.Value.Kind == pipeline.Array && !slices.ContainsFunc(f.Value.Items, func(n *pipeline.Node) bool { return n.Kind != pipeline.Object }) {
			for _, item := range f.Value.Items {
				parts = append(parts, mongoParts(t, item)...)
			}
			continue
		}
		key, _ := json.Marshal(f.Key)
		parts = append(parts, t.Schema+"."+t.Name+" "+string(key)+": "+canonical(f.Value))
	}
	return parts
}

// canonical writes a value in one way, as MongoDB compares it: the operators
// of an object in any order, numbers by their value, and dates by their time.
// An object of fields keeps its order, which MongoDB compares too.
func canonical(n *pipeline.Node) string {
	switch n.Kind {
	case pipeline.String:
		b, _ := json.Marshal(n.Text)
		return string(b)
	case pipeline.Number:
		if r, ok := new(big.Rat).SetString(n.Text); ok {
			return r.RatString()
		}
		return n.Text
	case pipeline.Array:
		items := make([]string, len(n.Items))
		for i, item := range n.Items {
			items[i] = canonical(item)
		}
		return "[" + strings.Join(items, ", ") + "]"
	case pipeline.Object:
		if v, ok := typedValue(n); ok {
			return v
		}
		fields := make([]string, len(n.Fields))
		operators := true
		for i, f := range n.Fields {
			key, _ := json.Marshal(f.Key)
			fields[i] = string(key) + ": " + canonical(f.Value)
			operators = operators && strings.HasPrefix(f.Key, "$")
		}
		if operators {
			slices.Sort(fields)
		}
		return "{" + strings.Join(fields, ", ") + "}"
	}
	return n.Text
}

// typedValue writes Extended JSON's numbers as numbers, and its dates as times.
func typedValue(n *pipeline.Node) (string, bool) {
	inner := n.Get(n.Operator())
	switch n.Operator() {
	case "$numberInt", "$numberLong", "$numberDouble", "$numberDecimal":
		if inner.Kind == pipeline.String {
			if r, ok := new(big.Rat).SetString(inner.Text); ok {
				return r.RatString(), true
			}
		}
	case "$date":
		var at time.Time
		switch {
		case inner.Kind == pipeline.String:
			t, err := time.Parse(time.RFC3339Nano, inner.Text)
			if err != nil {
				return "", false
			}
			at = t
		case inner.Operator() == "$numberLong" && inner.Get("$numberLong").Kind == pipeline.String:
			ms, err := strconv.ParseInt(inner.Get("$numberLong").Text, 10, 64)
			if err != nil {
				return "", false
			}
			at = time.UnixMilli(ms)
		default:
			return "", false
		}
		return `{"$date": "` + at.UTC().Format(time.RFC3339Nano) + `"}`, true
	}
	return "", false
}

// ReadMongoCondition reads a segment's condition on a collection: a $match
// document, such as {"status": "active"}. Nothing but one document is
// accepted, so it's safe in MongoConditionQuery.
func ReadMongoCondition(t Table, condition string) (Condition, error) {
	n, err := pipeline.Parse(condition)
	if err != nil {
		return nil, err
	}
	if n.Kind != pipeline.Object {
		return nil, ErrNotCondition
	}
	// The same checks as a stage's, such as that a date has a time.
	if _, err := pipeline.Read(MongoConditionQuery(t, condition, `{"$limit": 1}`)); err != nil {
		return nil, err
	}
	return Condition(mongoParts(t, n)), nil
}

// MongoConditionQuery is a query of a collection's documents where a condition
// holds, with stages after it. The condition must be one that
// ReadMongoCondition accepts.
func MongoConditionQuery(t Table, condition string, after ...string) string {
	name, _ := json.Marshal(t.Name)
	return `{"collection": ` + string(name) + `, "pipeline": [` + strings.Join(append([]string{`{"$match": ` + condition + `}`}, after...), ", ") + `]}`
}

// MongoCountQuery counts a collection's documents, and those that a condition
// matches, in two columns of one row.
func MongoCountQuery(t Table, condition string) string {
	name, _ := json.Marshal(t.Name)
	return `{"collection": ` + string(name) + `, "pipeline": [` +
		`{"$facet": {"matching": [{"$match": ` + condition + `}, {"$count": "n"}], "total": [{"$count": "n"}]}}, ` +
		`{"$project": {"matching": {"$ifNull": [{"$first": "$matching.n"}, 0]}, "total": {"$ifNull": [{"$first": "$total.n"}, 0]}}}]}`
}
