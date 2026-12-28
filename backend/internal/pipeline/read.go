// Package pipeline reads MongoDB queries, which Glint takes as JSON: one
// collection and the stages of an aggregation pipeline. It keeps where each
// value is in the text, so that errors, filters, and steps can point at it.
// It only reads: what may run is for source/mongodb to decide.
package pipeline

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Kind is what a JSON value is.
type Kind int

const (
	Object Kind = iota + 1
	Array
	String
	Number
	Bool
	Null
)

// Node is a JSON value and its place in the text.
type Node struct {
	Kind Kind
	// Start and End are the value's bytes in the text, End not included.
	Start, End int
	// Fields are an object's keys and values, in their order.
	Fields []Field
	// Items are an array's values.
	Items []*Node
	// Text is a string's value, a number as it's written, or true or false.
	Text string
}

// Field is one of an object's keys, and its value.
type Field struct {
	Key string
	// KeyStart and KeyEnd are the key's bytes, with its quotes.
	KeyStart, KeyEnd int
	Value            *Node
}

// Get is the value of an object's key, or nil.
func (n *Node) Get(key string) *Node {
	if n == nil || n.Kind != Object {
		return nil
	}
	for _, f := range n.Fields {
		if f.Key == key {
			return f.Value
		}
	}
	return nil
}

// Operator is the key of an object with only one key, such as a stage's
// name, or "".
func (n *Node) Operator() string {
	if n == nil || n.Kind != Object || len(n.Fields) != 1 {
		return ""
	}
	return n.Fields[0].Key
}

// Error is a query that Glint can't read or won't run. Its message is written
// for the person, and can quote the query.
type Error struct {
	Message string
	Hint    string
	// Offset is the byte it's about, or -1.
	Offset int
}

func (e *Error) Error() string { return e.Message }

// Position counts characters from 1 to where the error is, as source.QueryError
// does, or is zero if it isn't known.
func (e *Error) Position(text string) int32 {
	if e.Offset < 0 || e.Offset > len(text) {
		return 0
	}
	return int32(utf8.RuneCountInString(text[:e.Offset])) + 1
}

// errorAt makes an Error about a place in the text.
func errorAt(offset int, format string, args ...any) *Error {
	return &Error{Message: fmt.Sprintf(format, args...), Offset: offset}
}

// deepest is how far values can nest, well within what MongoDB allows.
const deepest = 100

// Parse reads one JSON value, refusing duplicate keys and anything after it.
func Parse(text string) (*Node, *Error) {
	p := &parser{text: text, dec: json.NewDecoder(strings.NewReader(text))}
	p.dec.UseNumber()
	root, err := p.value(0)
	if err != nil {
		return nil, err
	}
	after := p.next()
	if _, more := p.dec.Token(); !errors.Is(more, io.EOF) {
		return nil, errorAt(after, "Write one query. There's more after it ends.")
	}
	return root, nil
}

type parser struct {
	text string
	dec  *json.Decoder
}

// next is where the next token starts: the decoder is at the end of the last
// one, before any space, comma, or colon.
func (p *parser) next() int {
	i := int(p.dec.InputOffset())
	for i < len(p.text) && strings.IndexByte(" \t\r\n,:", p.text[i]) >= 0 {
		i++
	}
	return i
}

func (p *parser) syntax(err error, at int) *Error {
	var syntax *json.SyntaxError
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || strings.Contains(err.Error(), "unexpected end of JSON input") {
		return errorAt(len(p.text), "The query ends too soon. Check that every { and [ is closed.")
	}
	if errors.As(err, &syntax) {
		// Offset is where the character it couldn't read is.
		return errorAt(int(syntax.Offset), "This isn't valid JSON here: %s.", strings.TrimPrefix(syntax.Error(), "invalid character "))
	}
	return errorAt(at, "This isn't valid JSON here.")
}

func (p *parser) value(depth int) (*Node, *Error) {
	start := p.next()
	if depth > deepest {
		return nil, errorAt(start, "This is nested too deeply.")
	}
	tok, err := p.dec.Token()
	if err != nil {
		return nil, p.syntax(err, start)
	}
	n := &Node{Start: start}
	switch t := tok.(type) {
	case json.Delim:
		switch t {
		case '{':
			n.Kind = Object
			seen := map[string]bool{}
			for p.dec.More() {
				keyStart := p.next()
				key, err := p.dec.Token()
				if err != nil {
					return nil, p.syntax(err, keyStart)
				}
				name, _ := key.(string)
				if seen[name] {
					return nil, errorAt(keyStart, "%s is here twice. Keep only one of them.", strconv.Quote(name))
				}
				seen[name] = true
				keyEnd := int(p.dec.InputOffset())
				v, verr := p.value(depth + 1)
				if verr != nil {
					return nil, verr
				}
				n.Fields = append(n.Fields, Field{Key: name, KeyStart: keyStart, KeyEnd: keyEnd, Value: v})
			}
		case '[':
			n.Kind = Array
			for p.dec.More() {
				v, verr := p.value(depth + 1)
				if verr != nil {
					return nil, verr
				}
				n.Items = append(n.Items, v)
			}
		default:
			return nil, errorAt(start, "This isn't valid JSON here.")
		}
		// The closing bracket.
		if _, err := p.dec.Token(); err != nil {
			return nil, p.syntax(err, p.next())
		}
	case string:
		n.Kind, n.Text = String, t
	case json.Number:
		n.Kind, n.Text = Number, string(t)
	case bool:
		n.Kind, n.Text = Bool, strconv.FormatBool(t)
	case nil:
		n.Kind = Null
	}
	n.End = int(p.dec.InputOffset())
	return n, nil
}

// Query is a MongoDB query that Glint could read.
type Query struct {
	Text string
	Root *Node
	// Collection is empty when the pipeline makes its own documents, with
	// $documents.
	Collection string
	// Pipeline is the array of stages.
	Pipeline *Node
}

// Stages are the pipeline's stages.
func (q *Query) Stages() []*Node { return q.Pipeline.Items }

// example is a query to show in errors.
const example = `{"collection": "orders", "pipeline": [{"$match": {"status": "paid"}}]}`

// Read reads a query: an object with "collection" and "pipeline". Each stage
// is an object with one key, its name.
func Read(text string) (*Query, *Error) {
	if shell, ok := fromShell(text); ok {
		return nil, &Error{
			Message: "Write the query as JSON, rather than as in MongoDB's shell.",
			Hint:    "As JSON, it's:\n" + shell,
			Offset:  -1,
		}
	}
	if strings.HasPrefix(strings.TrimSpace(text), "db.") {
		return nil, &Error{Message: "Write the query as JSON, rather than as in MongoDB's shell, such as " + example, Offset: -1}
	}
	root, err := Parse(text)
	if err != nil {
		return nil, err
	}
	if root.Kind == Array {
		return nil, errorAt(root.Start, "Name the collection, with the pipeline beside it, such as %s", example)
	}
	if root.Kind != Object {
		return nil, errorAt(root.Start, "A query is an object with a collection and a pipeline, such as %s", example)
	}
	q := &Query{Text: text, Root: root}
	for _, f := range root.Fields {
		switch f.Key {
		case "collection":
			if f.Value.Kind != String || f.Value.Text == "" {
				return nil, errorAt(f.Value.Start, "The collection is its name, in quotes.")
			}
			q.Collection = f.Value.Text
		case "pipeline":
			if f.Value.Kind != Array {
				return nil, errorAt(f.Value.Start, "The pipeline is a list of stages, in [ and ].")
			}
			q.Pipeline = f.Value
		default:
			return nil, errorAt(f.KeyStart, `A query has only "collection" and "pipeline", not %s.`, strconv.Quote(f.Key))
		}
	}
	if q.Pipeline == nil {
		return nil, errorAt(root.Start, `Add a "pipeline", even an empty one: [].`)
	}
	if err := checkShapes(q.Pipeline); err != nil {
		return nil, err
	}
	if q.Collection == "" && (len(q.Stages()) == 0 || q.Stages()[0].Operator() != "$documents") {
		return nil, errorAt(root.Start, `Add the "collection" that the pipeline reads.`)
	}
	return q, nil
}

// checkShapes checks that each stage is one stage, and that dates have times.
func checkShapes(pipeline *Node) *Error {
	for _, stage := range pipeline.Items {
		if stage.Kind != Object || len(stage.Fields) == 0 {
			return errorAt(stage.Start, `Each stage is an object with its name, such as {"$match": {…}}.`)
		}
		if len(stage.Fields) > 1 {
			return errorAt(stage.Fields[1].KeyStart, "Put each stage in its own { }. This one has %s and %s.",
				strconv.Quote(stage.Fields[0].Key), strconv.Quote(stage.Fields[1].Key))
		}
		if !strings.HasPrefix(stage.Fields[0].Key, "$") {
			return errorAt(stage.Fields[0].KeyStart, "A stage's name starts with $, such as $match, not %s.", strconv.Quote(stage.Fields[0].Key))
		}
	}
	return checkDates(pipeline)
}

var dayOnly = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

// checkDates refuses {"$date": "2026-01-01"}, which MongoDB's own reader
// refuses with a message that doesn't say why.
func checkDates(n *Node) *Error {
	if n.Operator() == "$date" {
		if v := n.Fields[0].Value; v.Kind == String && dayOnly.MatchString(v.Text) {
			return errorAt(v.Start, `Give the date a time, such as {"$date": "%sT00:00:00Z"}.`, v.Text)
		}
	}
	for _, f := range n.Fields {
		if err := checkDates(f.Value); err != nil {
			return err
		}
	}
	for _, item := range n.Items {
		if err := checkDates(item); err != nil {
			return err
		}
	}
	return nil
}

// Walk calls visit for n and every value inside it, depth first, until visit
// returns false.
func Walk(n *Node, visit func(*Node) bool) bool {
	if !visit(n) {
		return false
	}
	for _, f := range n.Fields {
		if !Walk(f.Value, visit) {
			return false
		}
	}
	for _, item := range n.Items {
		if !Walk(item, visit) {
			return false
		}
	}
	return true
}
