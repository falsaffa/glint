package mcpserver

import (
	_ "embed"
	"fmt"
	"regexp"
	"strings"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"
	"google.golang.org/protobuf/types/descriptorpb"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// api describes everything in proto/ with its comments, which the generated Go
// code leaves out. `make generate` writes it.
//
//go:embed api.binpb
var api []byte

// comments are what proto/ says about each method, message, field, and enum value.
type comments map[protoreflect.FullName]string

func loadComments() (comments, error) {
	var set descriptorpb.FileDescriptorSet
	if err := proto.Unmarshal(api, &set); err != nil {
		return nil, fmt.Errorf("read api.binpb: %w", err)
	}
	docs := comments{}
	for _, f := range set.File {
		file, err := protodesc.NewFile(f, protoregistry.GlobalFiles)
		if err != nil {
			return nil, fmt.Errorf("read api.binpb: %w", err)
		}
		add := func(d protoreflect.Descriptor) {
			at := file.SourceLocations().ByDescriptor(d)
			text := strings.Join(strings.Fields(at.LeadingComments+" "+at.TrailingComments), " ")
			if text != "" {
				docs[d.FullName()] = text
			}
		}
		for i := range file.Services().Len() {
			methods := file.Services().Get(i).Methods()
			for j := range methods.Len() {
				add(methods.Get(j))
			}
		}
		for i := range file.Messages().Len() {
			message := file.Messages().Get(i)
			add(message)
			for j := range message.Fields().Len() {
				add(message.Fields().Get(j))
			}
		}
		for i := range file.Enums().Len() {
			values := file.Enums().Get(i).Values()
			for j := range values.Len() {
				add(values.Get(j))
			}
		}
	}
	return docs, nil
}

var methodMention = regexp.MustCompile(`\b[A-Z][a-z]+[A-Z][A-Za-z]+\b`)

// describe turns "ListCharts returns the charts…" into "Returns the charts…",
// and the names of other methods into those of their tools.
func (c comments) describe(method protoreflect.MethodDescriptor, all []protoreflect.MethodDescriptor) string {
	text := strings.TrimPrefix(c[method.FullName()], string(method.Name())+" ")
	if text == "" {
		return ""
	}
	text = strings.ToUpper(text[:1]) + text[1:]
	return methodMention.ReplaceAllStringFunc(text, func(word string) string {
		for _, m := range all {
			if string(m.Name()) == word {
				return toolName(m)
			}
		}
		return word
	})
}

type schema = map[string]any

// inputSchema describes a message as JSON Schema. It writes nested messages in
// place, since some AI apps can't follow references, except a filter's value,
// which filterValueTool describes, and leaves out what the server fills in. No
// request nests a message in itself.
func (c comments) inputSchema(message protoreflect.MessageDescriptor) schema {
	return c.describeMessage(message, true)
}

// messageSchema describes a message in full, filter values included.
func (c comments) messageSchema(message protoreflect.MessageDescriptor) schema {
	return c.describeMessage(message, false)
}

func (c comments) describeMessage(message protoreflect.MessageDescriptor, input bool) schema {
	pointToFilterValues := input
	properties := schema{}
	for i := range message.Fields().Len() {
		field := message.Fields().Get(i)
		if input && serverFills(field) || notFromApps(field) || deprecated(field) {
			continue
		}
		value := c.valueSchema(field, pointToFilterValues)
		if field.IsList() {
			value = schema{"type": "array", "items": value}
		}
		text := c[field.FullName()]
		if text == "" && field.Message() != nil {
			text = c.about(field.Message())
		}
		if isChartConfig(field) {
			text = "The chart config, as get_chart_config_schema describes it."
		}
		switch {
		case pointToFilterValues && isFilterValue(field):
			text = strings.TrimSpace(text + " A filter value, as " + filterValueTool + " describes it.")
		case field.Message() != nil:
			text = strings.TrimSpace(text + oneOfNotes(field.Message()))
		}
		if text != "" {
			value["description"] = text
		}
		properties[string(field.Name())] = value
	}
	return schema{"type": "object", "properties": properties, "additionalProperties": false}
}

// about is what a message is, without its name: "TimeRange is a period of time."
// becomes "A period of time."
func (c comments) about(message protoreflect.MessageDescriptor) string {
	text := c[message.FullName()]
	if rest, ok := strings.CutPrefix(text, string(message.Name())+" is "); ok && rest != "" {
		return strings.ToUpper(rest[:1]) + rest[1:]
	}
	return text
}

// oneOfNotes says which of a message's fields can't be set together.
func oneOfNotes(message protoreflect.MessageDescriptor) string {
	out := ""
	for i := range message.Oneofs().Len() {
		if oneof := message.Oneofs().Get(i); !oneof.IsSynthetic() {
			out += " Set only one of " + names(oneof.Fields()) + "."
		}
	}
	return out
}

func (c comments) valueSchema(field protoreflect.FieldDescriptor, pointToFilterValues bool) schema {
	if isChartConfig(field) || (pointToFilterValues && isFilterValue(field)) {
		return schema{"type": "object"}
	}
	switch field.Kind() {
	case protoreflect.MessageKind:
		return c.describeMessage(field.Message(), pointToFilterValues)
	case protoreflect.EnumKind:
		var values []string
		for i := range field.Enum().Values().Len() {
			// The first is the same as leaving the field out.
			if value := field.Enum().Values().Get(i); value.Number() != 0 {
				values = append(values, string(value.Name()))
			}
		}
		return schema{"type": "string", "enum": values}
	case protoreflect.BoolKind:
		return schema{"type": "boolean"}
	case protoreflect.StringKind:
		return schema{"type": "string"}
	case protoreflect.DoubleKind, protoreflect.FloatKind:
		return schema{"type": "number"}
	case protoreflect.BytesKind:
		return schema{"type": "string", "contentEncoding": "base64"}
	}
	return schema{"type": "integer"}
}

func names(fields protoreflect.FieldDescriptors) string {
	var out []string
	for i := range fields.Len() {
		if !notFromApps(fields.Get(i)) && !deprecated(fields.Get(i)) {
			out = append(out, string(fields.Get(i).Name()))
		}
	}
	return strings.Join(out, ", ")
}

func serverFills(field protoreflect.FieldDescriptor) bool {
	marked, _ := proto.GetExtension(field.Options(), glintv1.E_ServerFills).(bool)
	return marked
}

// deprecated says whether a field has been replaced, such as sql by query.
// Tools neither take nor return one: the API still has it for clients built
// against it, and AI apps read the tools afresh in every conversation. One that
// an app sends anyway still works, as it does for other clients.
func deprecated(field protoreflect.FieldDescriptor) bool {
	options, ok := field.Options().(*descriptorpb.FieldOptions)
	return ok && options.GetDeprecated()
}

// notFromApps says whether tools don't take a field, though the API does.
func notFromApps(field protoreflect.FieldDescriptor) bool {
	marked, _ := proto.GetExtension(field.Options(), glintv1.E_NotFromApps).(bool)
	return marked
}

func isChartConfig(field protoreflect.FieldDescriptor) bool {
	marked, _ := proto.GetExtension(field.Options(), glintv1.E_ChartConfig).(bool)
	return marked
}
