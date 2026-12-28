package mongodb

import (
	"encoding/base64"
	"math"
	"strconv"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/falsaffa/glint/backend/internal/source"
)

const (
	// mostColumns keeps documents with many fields from making thousands.
	mostColumns = 500
	// deepestColumn is how far objects are split into columns by path.
	deepestColumn = 10
)

// shape is what the documents hold at one path.
type shape struct {
	// object is whether it's an object in some document, and other whether
	// it's something else in some, besides null.
	object, other bool
	// keys are an object's keys, in the order they were first seen.
	keys []string
	sub  map[string]*shape
}

func (s *shape) add(v bson.RawValue, depth int) {
	switch v.Type {
	case bson.TypeNull:
	case bson.TypeEmbeddedDocument:
		s.object = true
		if depth >= deepestColumn {
			return
		}
		elements, err := v.Document().Elements()
		if err != nil {
			s.other = true
			return
		}
		for _, e := range elements {
			s.child(e.Key()).add(e.Value(), depth+1)
		}
	default:
		s.other = true
	}
}

func (s *shape) child(key string) *shape {
	if s.sub == nil {
		s.sub = map[string]*shape{}
	}
	c, ok := s.sub[key]
	if !ok {
		c = &shape{}
		s.sub[key] = c
		s.keys = append(s.keys, key)
	}
	return c
}

// splits is whether a path's columns are its fields: when it's an object in
// every document that has it, and has fields.
func (s *shape) splits(depth int) bool {
	return s.object && !s.other && len(s.keys) > 0 && depth < deepestColumn
}

// table makes rows and columns from documents. An object becomes a column for
// each of its fields, by path, and a missing field is null.
func table(docs []bson.Raw) *source.Result {
	root := &shape{}
	for _, doc := range docs {
		root.add(bson.RawValue{Type: bson.TypeEmbeddedDocument, Value: doc}, 0)
	}
	// _id comes first, as MongoDB returns it.
	for i, key := range root.keys {
		if key == "_id" && i > 0 {
			root.keys = append([]string{"_id"}, append(root.keys[:i:i], root.keys[i+1:]...)...)
			break
		}
	}
	var paths [][]string
	var collect func(s *shape, prefix []string, depth int)
	collect = func(s *shape, prefix []string, depth int) {
		for _, key := range s.keys {
			path := append(prefix[:len(prefix):len(prefix)], key)
			if c := s.sub[key]; c.splits(depth + 1) {
				collect(c, path, depth+1)
			} else {
				paths = append(paths, path)
			}
		}
	}
	collect(root, nil, 0)
	result := &source.Result{}
	if len(paths) > mostColumns {
		paths, result.Truncated = paths[:mostColumns], true
	}
	types := make([]columnType, len(paths))
	for _, doc := range docs {
		row := make([]*string, len(paths))
		for i, path := range paths {
			v, err := doc.LookupErr(path...)
			if err != nil || v.Type == bson.TypeNull || v.Type == bson.TypeUndefined {
				continue
			}
			types[i].add(v.Type)
			text := valueText(v)
			row[i] = &text
		}
		result.Rows = append(result.Rows, row)
	}
	for i, path := range paths {
		result.Columns = append(result.Columns, source.ResultColumn{Name: strings.Join(path, "."), Type: types[i].name()})
	}
	return result
}

// columnType is the type that a column's values share.
type columnType struct {
	seen map[bson.Type]bool
}

func (c *columnType) add(t bson.Type) {
	if c.seen == nil {
		c.seen = map[bson.Type]bool{}
	}
	c.seen[t] = true
}

var numbers = []bson.Type{bson.TypeDecimal128, bson.TypeDouble, bson.TypeInt64, bson.TypeInt32}

// name is the BSON type the values share. Numbers of different types share
// the widest. Values of different kinds of type are mixed.
func (c columnType) name() string {
	if len(c.seen) == 0 {
		return "null"
	}
	allNumbers := true
	for t := range c.seen {
		allNumbers = allNumbers && (t == bson.TypeDecimal128 || t == bson.TypeDouble || t == bson.TypeInt64 || t == bson.TypeInt32)
	}
	if allNumbers {
		for _, t := range numbers {
			if c.seen[t] {
				return typeName(t)
			}
		}
	}
	if len(c.seen) > 1 {
		return "mixed"
	}
	for t := range c.seen {
		return typeName(t)
	}
	return "null"
}

// valueText writes a value as charts read it, keeping every digit.
func valueText(v bson.RawValue) string {
	switch v.Type {
	case bson.TypeString:
		return v.StringValue()
	case bson.TypeInt32:
		return strconv.FormatInt(int64(v.Int32()), 10)
	case bson.TypeInt64:
		return strconv.FormatInt(v.Int64(), 10)
	case bson.TypeDouble:
		f := v.Double()
		switch {
		case math.IsNaN(f):
			return "NaN"
		case math.IsInf(f, 1):
			return "Infinity"
		case math.IsInf(f, -1):
			return "-Infinity"
		}
		return strconv.FormatFloat(f, 'g', -1, 64)
	case bson.TypeDecimal128:
		return v.Decimal128().String()
	case bson.TypeBoolean:
		return strconv.FormatBool(v.Boolean())
	case bson.TypeDateTime:
		return time.UnixMilli(v.DateTime()).UTC().Format("2006-01-02T15:04:05.999Z07:00")
	case bson.TypeObjectID:
		return v.ObjectID().Hex()
	case bson.TypeBinary:
		_, data := v.Binary()
		return base64.StdEncoding.EncodeToString(data)
	}
	// Arrays, objects, and the rarer types, as Extended JSON.
	text, err := bson.MarshalExtJSON(bson.D{{Key: "v", Value: v}}, false, false)
	if err != nil {
		return v.String()
	}
	return strings.TrimSuffix(strings.TrimPrefix(string(text), `{"v":`), "}")
}
