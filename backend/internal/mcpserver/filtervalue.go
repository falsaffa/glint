package mcpserver

import (
	"context"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"google.golang.org/protobuf/reflect/protoreflect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// filterValueTool describes a filter's value once. A value can be a time, a
// time grain, text, a number, true or false, or any, each with its own shape,
// and many tools take one: written out in each, they'd take half of what AI
// apps read before a conversation starts. So those tools point here instead,
// as they do to get_chart_config_schema for chart configs.
const filterValueTool = "get_filter_value_schema"

// filterValue is the message filterValueTool describes.
var filterValue = (&glintv1.FilterValue{}).ProtoReflect().Descriptor()

func isFilterValue(field protoreflect.FieldDescriptor) bool {
	return field.Kind() == protoreflect.MessageKind && field.Message().FullName() == filterValue.FullName()
}

// filterValues serves filterValueTool.
type filterValues struct {
	schema schema
}

func newFilterValues(docs comments) *filterValues {
	return &filterValues{schema: docs.messageSchema(filterValue)}
}

func (f *filterValues) definition() *mcp.Tool {
	no := false
	return &mcp.Tool{
		Name:        filterValueTool,
		Description: "Returns the JSON Schema of a filter's value: a time, a time grain, text, a number, true or false, or any, which is no condition at all. Call it before giving any filter a value.",
		InputSchema: schema{"type": "object", "additionalProperties": false, "properties": schema{}},
		Annotations: &mcp.ToolAnnotations{Title: "Get filter value schema", ReadOnlyHint: true, DestructiveHint: &no, OpenWorldHint: &no},
	}
}

func (f *filterValues) call(context.Context, *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	text, err := toJSON(f.schema)
	if err != nil {
		return nil, err
	}
	return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: text}}}, nil
}
