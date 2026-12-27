package server

import (
	"context"
	"sync"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// replacedFields keeps clients built against a deprecated field working, such
// as one that sends sql, now that the API takes query. In a request, it moves
// the old field's value into the new one when the new one is empty, so
// handlers only ever read the new one. In an answer, it copies the new field
// into the old one. The fields are paired by their replaced_by option.
var replacedFields = connect.WithInterceptors(connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
	return func(ctx context.Context, req connect.AnyRequest) (connect.AnyResponse, error) {
		if m, ok := req.Any().(proto.Message); ok {
			replace(m.ProtoReflect(), toNew)
		}
		res, err := next(ctx, req)
		if res != nil {
			if m, ok := res.Any().(proto.Message); ok {
				replace(m.ProtoReflect(), toOld)
			}
		}
		return res, err
	}
}))

type direction int

const (
	// toNew is for requests: the new field wins, and the old one is cleared.
	toNew direction = iota
	// toOld is for answers: the old field gets the new one's value.
	toOld
)

// pair is a deprecated field and the one that replaces it.
type pair struct{ old, new protoreflect.FieldDescriptor }

// shape is what replace needs to know about a kind of message.
type shape struct {
	pairs []pair
	// nested are the fields that hold messages that have pairs, at any depth.
	nested []protoreflect.FieldDescriptor
}

// shapes holds a shape for each kind of message, by its full name.
var shapes sync.Map

func shapeOf(d protoreflect.MessageDescriptor) *shape {
	if s, ok := shapes.Load(d.FullName()); ok {
		return s.(*shape)
	}
	s := &shape{pairs: pairsOf(d)}
	fields := d.Fields()
	for i := range fields.Len() {
		if held := heldMessage(fields.Get(i)); held != nil && hasPairs(held, map[protoreflect.FullName]bool{}) {
			s.nested = append(s.nested, fields.Get(i))
		}
	}
	shapes.Store(d.FullName(), s)
	return s
}

// pairsOf lists a message's own deprecated fields and their replacements.
func pairsOf(d protoreflect.MessageDescriptor) []pair {
	var out []pair
	fields := d.Fields()
	for i := range fields.Len() {
		f := fields.Get(i)
		name, _ := proto.GetExtension(f.Options(), glintv1.E_ReplacedBy).(string)
		if name == "" {
			continue
		}
		to := fields.ByName(protoreflect.Name(name))
		if to == nil || to.Kind() != f.Kind() || to.Cardinality() != f.Cardinality() {
			panic("the replaced_by of " + string(f.FullName()) + " names no field of the same type")
		}
		out = append(out, pair{old: f, new: to})
	}
	return out
}

// hasPairs says whether a message, or one it holds at any depth, has a
// deprecated field with a replacement. seen ends messages that hold themselves.
func hasPairs(d protoreflect.MessageDescriptor, seen map[protoreflect.FullName]bool) bool {
	if seen[d.FullName()] {
		return false
	}
	seen[d.FullName()] = true
	if len(pairsOf(d)) > 0 {
		return true
	}
	fields := d.Fields()
	for i := range fields.Len() {
		if held := heldMessage(fields.Get(i)); held != nil && hasPairs(held, seen) {
			return true
		}
	}
	return false
}

// heldMessage is the kind of message a field holds, as a value, in a list, or
// as a map's values, or nil.
func heldMessage(f protoreflect.FieldDescriptor) protoreflect.MessageDescriptor {
	if f.IsMap() {
		return f.MapValue().Message()
	}
	return f.Message()
}

func replace(m protoreflect.Message, dir direction) {
	s := shapeOf(m.Descriptor())
	for _, p := range s.pairs {
		switch dir {
		case toNew:
			if m.Has(p.old) && !m.Has(p.new) {
				m.Set(p.new, m.Get(p.old))
			}
			m.Clear(p.old)
		case toOld:
			if m.Has(p.new) {
				m.Set(p.old, m.Get(p.new))
			} else {
				m.Clear(p.old)
			}
		}
	}
	for _, f := range s.nested {
		if !m.Has(f) {
			continue
		}
		v := m.Get(f)
		switch {
		case f.IsMap():
			v.Map().Range(func(_ protoreflect.MapKey, item protoreflect.Value) bool {
				replace(item.Message(), dir)
				return true
			})
		case f.IsList():
			for i := range v.List().Len() {
				replace(v.List().Get(i).Message(), dir)
			}
		default:
			replace(v.Message(), dir)
		}
	}
}
