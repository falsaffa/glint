package mongodb

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"math"
	"slices"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"go.mongodb.org/mongo-driver/v2/mongo/readpref"

	"github.com/falsaffa/glint/backend/internal/source"
)

const (
	// sampleSize is how many documents describe a collection.
	sampleSize = 1000
	// sampleTime is how long one collection can take, so a sync can't slow a
	// production database for long.
	sampleTime = 10 * time.Second
	// mostKeys is how many keys an object can have before they're taken for
	// data, such as customers' IDs, and none of them are kept.
	mostKeys = 50
	// mostFields and deepest bound what one collection's sample can hold.
	mostFields = 2000
	deepest    = 20
)

// InArray is a field's comment when it's inside documents in an array.
const InArray = "Inside an array: a condition on it matches any element."

// ReadSchema describes each collection from 1,000 of its documents, picked by
// MongoDB, or from its $jsonSchema validator if it has one. It keeps fields'
// names and types, and how many of the documents have them: never a value.
func (cfg Config) ReadSchema(ctx context.Context) (*source.Schema, error) {
	client, release, err := cfg.use()
	if err != nil {
		return nil, err
	}
	defer release()
	db := client.Database(cfg.Database)
	cursor, err := db.ListCollections(ctx, bson.D{})
	if err != nil {
		return nil, explain(cfg, err)
	}
	var listed []struct {
		Name    string `bson:"name"`
		Type    string `bson:"type"`
		Options struct {
			Validator bson.Raw `bson:"validator"`
		} `bson:"options"`
	}
	if err := cursor.All(ctx, &listed); err != nil {
		return nil, explain(cfg, err)
	}
	schema := &source.Schema{}
	for _, c := range listed {
		if strings.HasPrefix(c.Name, "system.") {
			continue
		}
		table := source.Table{TableName: source.TableName{Schema: cfg.Database, Name: c.Name}, Kind: tableKinds[c.Type]}
		if table.Kind == "" {
			table.Kind = "collection"
		}
		if described, ok := fromValidator(c.Options.Validator); ok {
			table.Columns = described
		} else if table.Columns, err = sample(ctx, db, c.Name, cfg.readPreference()); err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			// Its name is still worth having, without fields.
			slog.Warn("couldn't sample a collection", "error", err)
		}
		schema.Tables = append(schema.Tables, table)
	}
	slices.SortFunc(schema.Tables, func(a, b source.Table) int { return cmp.Compare(a.Name, b.Name) })
	return schema, nil
}

var tableKinds = map[string]string{"collection": "collection", "view": "view", "timeseries": "time_series"}

// field is what a sample says of one path, such as address.city.
type field struct {
	path  string
	first int
	// docs is how many documents have it, and types how many have each type.
	docs  int
	types map[string]int
	// keys are an object's keys, to tell whether they're data.
	keys    map[string]bool
	inArray bool
}

type sampling struct {
	fields map[string]*field
	// seen is what the current document has had, so each counts once.
	seen map[string]bool
}

func sample(ctx context.Context, db *mongo.Database, collection string, read *readpref.ReadPref) ([]source.Column, error) {
	// Sent as a command, since the driver's Aggregate leaves maxTimeMS out,
	// and without it the server keeps sampling after Glint stops waiting. A
	// command gets maxTimeMS from the context's deadline.
	ctx, cancel := context.WithTimeout(ctx, sampleTime)
	defer cancel()
	command := bson.D{
		{Key: "aggregate", Value: collection},
		{Key: "pipeline", Value: bson.A{bson.D{{Key: "$sample", Value: bson.D{{Key: "size", Value: sampleSize}}}}}},
		// The whole sample in one batch, so the cursor's time is the command's.
		{Key: "cursor", Value: bson.D{{Key: "batchSize", Value: sampleSize}}},
		{Key: "comment", Value: "glint: describe the collection"},
	}
	// A command doesn't take the client's Read from by itself.
	cursor, err := db.RunCommandCursor(ctx, command, options.RunCmd().SetReadPreference(read))
	if err != nil {
		return nil, err
	}
	defer cursor.Close(context.Background())
	s := sampling{fields: map[string]*field{}}
	documents := 0
	for cursor.Next(ctx) {
		documents++
		s.seen = map[string]bool{}
		s.walk(cursor.Current, "", false, 0)
	}
	if err := cursor.Err(); err != nil {
		return nil, err
	}
	return s.columns(documents), nil
}

func (s *sampling) walk(doc bson.Raw, prefix string, arrayed bool, depth int) {
	elements, err := doc.Elements()
	if err != nil || depth > deepest {
		return
	}
	for _, e := range elements {
		key := e.Key()
		if parent := s.fields[strings.TrimSuffix(prefix, ".")]; prefix != "" && parent != nil && len(parent.keys) <= mostKeys {
			parent.keys[key] = true
		}
		path := prefix + key
		f := s.fields[path]
		if f == nil {
			if len(s.fields) >= mostFields {
				continue
			}
			f = &field{path: path, first: len(s.fields), types: map[string]int{}, keys: map[string]bool{}}
			s.fields[path] = f
		}
		f.inArray = f.inArray || arrayed
		value := e.Value()
		typ := typeName(value.Type)
		if !s.seen[path] {
			s.seen[path] = true
			f.docs++
		}
		if !s.seen[path+"\x00"+typ] {
			s.seen[path+"\x00"+typ] = true
			f.types[typ]++
		}
		switch value.Type {
		case bson.TypeEmbeddedDocument:
			s.walk(value.Document(), path+".", arrayed, depth+1)
		case bson.TypeArray:
			items, err := value.Array().Values()
			if err != nil {
				continue
			}
			for _, item := range items {
				if item.Type == bson.TypeEmbeddedDocument {
					s.walk(item.Document(), path+".", true, depth+1)
				}
			}
		}
	}
}

// columns lists the fields in the order they were first seen, _id first. An
// object with more keys than mostKeys is one field, without its keys.
func (s *sampling) columns(documents int) []source.Column {
	collapsed := map[string]bool{}
	for path, f := range s.fields {
		if len(f.keys) > mostKeys {
			collapsed[path] = true
		}
	}
	var list []*field
	for path, f := range s.fields {
		under := false
		for p := range collapsed {
			under = under || strings.HasPrefix(path, p+".")
		}
		if !under {
			list = append(list, f)
		}
	}
	slices.SortFunc(list, func(a, b *field) int {
		if a.path == "_id" || b.path == "_id" {
			return cmp.Compare(btoi(b.path == "_id"), btoi(a.path == "_id"))
		}
		return cmp.Compare(a.first, b.first)
	})
	out := make([]source.Column, 0, len(list))
	for i, f := range list {
		seen := float64(f.docs) / float64(documents)
		c := source.Column{
			Name: f.path, Type: describeTypes(f.types, f.docs), Position: int32(i + 1), Seen: &seen,
			Nullable: f.docs < documents || f.types["null"] > 0,
		}
		if collapsed[f.path] {
			c.Type = "object"
		}
		if f.path == "_id" {
			one := int32(1)
			c.PrimaryKeyPosition = &one
		}
		if f.inArray {
			c.Comment = InArray
		}
		out = append(out, c)
	}
	return out
}

func btoi(b bool) int {
	if b {
		return 1
	}
	return 0
}

// describeTypes names one type, or each with its share, most first, such as
// "int 97%, string 3%".
func describeTypes(types map[string]int, docs int) string {
	names := make([]string, 0, len(types))
	for t := range types {
		names = append(names, t)
	}
	slices.SortFunc(names, func(a, b string) int { return cmp.Or(cmp.Compare(types[b], types[a]), cmp.Compare(a, b)) })
	if len(names) == 1 {
		return names[0]
	}
	parts := make([]string, len(names))
	for i, t := range names {
		share := math.Round(100 * float64(types[t]) / float64(docs))
		if share == 0 {
			parts[i] = t + " <1%"
		} else {
			parts[i] = fmt.Sprintf("%s %g%%", t, share)
		}
	}
	return strings.Join(parts, ", ")
}

// typeName is a BSON type by MongoDB's own name for it, as $type takes.
func typeName(t bson.Type) string {
	switch t {
	case bson.TypeDouble:
		return "double"
	case bson.TypeString:
		return "string"
	case bson.TypeEmbeddedDocument:
		return "object"
	case bson.TypeArray:
		return "array"
	case bson.TypeBinary:
		return "binData"
	case bson.TypeUndefined:
		return "undefined"
	case bson.TypeObjectID:
		return "objectId"
	case bson.TypeBoolean:
		return "bool"
	case bson.TypeDateTime:
		return "date"
	case bson.TypeNull:
		return "null"
	case bson.TypeRegex:
		return "regex"
	case bson.TypeDBPointer:
		return "dbPointer"
	case bson.TypeJavaScript:
		return "javascript"
	case bson.TypeSymbol:
		return "symbol"
	case bson.TypeCodeWithScope:
		return "javascriptWithScope"
	case bson.TypeInt32:
		return "int"
	case bson.TypeTimestamp:
		// MongoDB's own, which rarely holds people's data. Elsewhere, timestamp
		// means a date and time, and charts would read it as one.
		return "bson-timestamp"
	case bson.TypeInt64:
		return "long"
	case bson.TypeDecimal128:
		return "decimal"
	case bson.TypeMinKey:
		return "minKey"
	case bson.TypeMaxKey:
		return "maxKey"
	}
	return "unknown"
}

// fromValidator describes a collection from its $jsonSchema, when it has one.
func fromValidator(validator bson.Raw) ([]source.Column, bool) {
	if len(validator) == 0 {
		return nil, false
	}
	value, err := validator.LookupErr("$jsonSchema")
	if err != nil || value.Type != bson.TypeEmbeddedDocument {
		return nil, false
	}
	var out []source.Column
	describeObject(value.Document(), "", false, 0, &out)
	if len(out) == 0 {
		return nil, false
	}
	for i := range out {
		out[i].Position = int32(i + 1)
		if out[i].Name == "_id" {
			one := int32(1)
			out[i].PrimaryKeyPosition = &one
		}
	}
	return out, true
}

func describeObject(schema bson.Raw, prefix string, arrayed bool, depth int, out *[]source.Column) {
	props, err := schema.LookupErr("properties")
	if err != nil || props.Type != bson.TypeEmbeddedDocument || depth > deepest {
		return
	}
	required := map[string]bool{}
	if list, err := schema.LookupErr("required"); err == nil && list.Type == bson.TypeArray {
		values, _ := list.Array().Values()
		for _, v := range values {
			if name, ok := v.StringValueOK(); ok {
				required[name] = true
			}
		}
	}
	elements, _ := props.Document().Elements()
	for _, e := range elements {
		if e.Value().Type != bson.TypeEmbeddedDocument || len(*out) >= mostFields {
			continue
		}
		prop := e.Value().Document()
		types := schemaTypes(prop)
		c := source.Column{
			Name: prefix + e.Key(), Type: strings.Join(types, ", "),
			Nullable: !required[e.Key()] || slices.Contains(types, "null"),
		}
		if arrayed {
			c.Comment = InArray
		}
		*out = append(*out, c)
		describeObject(prop, c.Name+".", arrayed, depth+1, out)
		if items, err := prop.LookupErr("items"); err == nil && items.Type == bson.TypeEmbeddedDocument {
			describeObject(items.Document(), c.Name+".", true, depth+1, out)
		}
	}
}

// schemaTypes reads bsonType, or JSON Schema's own type, as one name or a list.
func schemaTypes(prop bson.Raw) []string {
	for _, key := range []string{"bsonType", "type"} {
		v, err := prop.LookupErr(key)
		if err != nil {
			continue
		}
		if name, ok := v.StringValueOK(); ok {
			return []string{name}
		}
		if v.Type == bson.TypeArray {
			values, _ := v.Array().Values()
			var names []string
			for _, each := range values {
				if name, ok := each.StringValueOK(); ok {
					names = append(names, name)
				}
			}
			if len(names) > 0 {
				return names
			}
		}
	}
	return []string{"unknown"}
}
