package mcpserver

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// Results go into an AI model's context, which has far less room than the
// website's table. What is left out is always counted.
const (
	maxRows     = 500
	maxRowBytes = 100 << 10
	maxBytes    = 200 << 10
)

// problem makes an error whose message the AI app reads as it is.
func problem(format string, args ...any) error {
	return fmt.Errorf(format, args...)
}

// parseInput reads a tool's arguments. A field the message doesn't have is an
// error, so that a misspelled one isn't ignored.
func parseInput(arguments json.RawMessage, into proto.Message, charts *chartConfigs) error {
	// Some apps send null when there are none.
	if len(arguments) == 0 || string(arguments) == "null" {
		return nil
	}
	var fields map[string]any
	if err := json.Unmarshal(arguments, &fields); err != nil {
		return problem("The arguments must be a JSON object.")
	}
	found, err := packConfigs(fields, into.ProtoReflect().Descriptor(), charts)
	if err != nil {
		return err
	}
	if found {
		// Only then, because it can change how large numbers are written.
		if arguments, err = json.Marshal(fields); err != nil {
			return err
		}
	}
	if err := protojson.Unmarshal(arguments, into); err != nil {
		return problem("The arguments don't fit this tool: %v", err)
	}
	return nil
}

// packConfigs checks chart configs and turns them from objects into the text
// the API takes. It reports whether there were any.
func packConfigs(fields map[string]any, message protoreflect.MessageDescriptor, charts *chartConfigs) (bool, error) {
	found := false
	for name, value := range fields {
		field := message.Fields().ByTextName(name)
		if field == nil {
			field = message.Fields().ByJSONName(name)
		}
		if field == nil {
			continue
		}
		if notFromApps(field) {
			// Apps send back what they read, and it's ignored there. What isn't
			// would be saved, so it's refused.
			if field.ContainingOneof() == nil {
				continue
			}
			return false, problem("The arguments don't fit this tool: it doesn't take %s, which only Glint's website can change.", name)
		}
		if isChartConfig(field) {
			config, ok := value.(map[string]any)
			if text, isText := value.(string); isText {
				ok = json.Unmarshal([]byte(text), &config) == nil && config != nil
			}
			if !ok {
				return false, problem("The chart config must be a JSON object.")
			}
			if err := charts.check(config); err != nil {
				return false, err
			}
			text, err := toJSON(config)
			if err != nil {
				return false, err
			}
			fields[name], found = text, true
			continue
		}
		if field.Message() == nil {
			continue
		}
		items, ok := value.([]any)
		if !ok {
			items = []any{value}
		}
		for _, item := range items {
			if nested, ok := item.(map[string]any); ok {
				inside, err := packConfigs(nested, field.Message(), charts)
				if err != nil {
					return false, err
				}
				found = found || inside
			}
		}
	}
	return found, nil
}

// output writes a response for an AI app. It is an error if it holds one from
// the database.
func output(message proto.Message) *mcp.CallToolResult {
	m := message.ProtoReflect()
	fields := render(m)
	// An empty list is an answer too.
	for i := range m.Descriptor().Fields().Len() {
		if field := m.Descriptor().Fields().Get(i); field.IsList() && !m.Has(field) {
			fields[string(field.Name())] = []any{}
		}
	}
	text, err := toJSON(fields)
	if err != nil {
		return failure("Something went wrong in Glint. Try again.")
	}
	if len(text) > maxBytes {
		return failure(fmt.Sprintf("The answer is too long to read, at %d KB. Ask for a part of it.", len(text)>>10))
	}
	_, isError := fields["error"]
	return &mcp.CallToolResult{IsError: isError, Content: []mcp.Content{&mcp.TextContent{Text: text}}}
}

// render turns a message into JSON fields, without those that are empty.
func render(m protoreflect.Message) map[string]any {
	if m.Descriptor().FullName() == (&glintv1.QueryResult{}).ProtoReflect().Descriptor().FullName() {
		return renderRows(m)
	}
	out := map[string]any{}
	m.Range(func(field protoreflect.FieldDescriptor, value protoreflect.Value) bool {
		if deprecated(field) {
			return true
		}
		if field.IsList() {
			items := make([]any, value.List().Len())
			for i := range items {
				items[i] = renderValue(field, value.List().Get(i))
			}
			out[string(field.Name())] = items
		} else {
			out[string(field.Name())] = renderValue(field, value)
		}
		return true
	})
	return out
}

func renderValue(field protoreflect.FieldDescriptor, value protoreflect.Value) any {
	switch {
	case isChartConfig(field):
		if config := []byte(value.String()); json.Valid(config) {
			return json.RawMessage(config)
		}
		return value.String()
	case field.Enum() != nil:
		if known := field.Enum().Values().ByNumber(value.Enum()); known != nil {
			return string(known.Name())
		}
		return int32(value.Enum())
	case field.Message() != nil && field.Message().FullName() == "google.protobuf.Timestamp":
		times := field.Message().Fields()
		seconds, nanos := value.Message().Get(times.ByName("seconds")).Int(), value.Message().Get(times.ByName("nanos")).Int()
		return time.Unix(seconds, nanos).UTC().Format(time.RFC3339)
	case field.Message() != nil:
		return render(value.Message())
	}
	return value.Interface()
}

// renderRows writes a query result as a list of columns and a list of rows,
// which is much shorter than naming every value.
func renderRows(m protoreflect.Message) map[string]any {
	// Tool calls use dynamic messages, so turn it into the generated type.
	var result glintv1.QueryResult
	data, err := proto.Marshal(m.Interface())
	if err == nil {
		err = proto.Unmarshal(data, &result)
	}
	if err != nil {
		return map[string]any{"note": "Glint couldn't read the result."}
	}
	return renderSomeRows(&result, maxRows, maxRowBytes, "Aggregate, filter, or select fewer columns to see all of it.")
}

func texts(row *glintv1.ResultRow) []*string {
	out := make([]*string, len(row.Values))
	for i, v := range row.Values {
		out[i] = v.Text
	}
	return out
}

// renderSomeRows writes at most this many rows and bytes of them. If it leaves
// any out, it says how many, and then rest.
func renderSomeRows(result *glintv1.QueryResult, most, mostBytes int, rest string) map[string]any {
	columns := make([]string, len(result.Columns))
	for i, c := range result.Columns {
		columns[i] = c.Name + " (" + c.Type + ")"
	}
	rows, size := [][]*string{}, 0
	for _, row := range result.Rows {
		values := texts(row)
		for _, v := range row.Values {
			size += len(v.GetText()) + 3
		}
		if len(rows) == most || size > mostBytes {
			break
		}
		rows = append(rows, values)
	}
	out := map[string]any{"columns": columns, "rows": rows, "row_count": len(result.Rows), "duration_ms": result.DurationMs}
	if result.Totals != nil {
		out["totals"] = texts(result.Totals)
	}
	var notes []string
	if left := len(result.Rows) - len(rows); left > 0 {
		notes = append(notes, fmt.Sprintf("Only the first %d of %d rows are here. %s", len(rows), len(result.Rows), rest))
	}
	if result.Truncated {
		notes = append(notes, fmt.Sprintf("The query has more rows: Glint stopped reading after %d.", len(result.Rows)))
	}
	if len(notes) > 0 {
		out["note"] = strings.Join(notes, " ")
	}
	return out
}
