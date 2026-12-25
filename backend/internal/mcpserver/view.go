package mcpserver

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// AI apps that support MCP Apps show a page of ours in the conversation, with
// the result of the tool that names it. Ours is one file with Glint's chart
// engine in it, built from website/src/mcp. See
// docs/specs/20261223221943-charts-in-ai-apps.md.
const (
	viewsExtension = "io.modelcontextprotocol/ui"
	viewType       = "text/html;profile=mcp-app"
	chartViewURI   = "ui://glint/chart.html"
	// chartKey is where a result holds what the page draws. It's in _meta, which
	// apps pass to the page and keep from the model. website/src/mcp reads it.
	chartKey = "glint/chart"
)

const (
	// shownRows is how many rows of a chart the model reads, to talk about it.
	shownRows, shownRowBytes = 20, 8 << 10
	// maxChartBytes is the most the page gets. Claude limits a result to about
	// 150,000 characters, and passes nothing on beyond that.
	maxChartBytes = 120_000
)

// addChartView offers the page to apps.
func addChartView(s *mcp.Server, page string) {
	meta := mcp.Meta{"ui": map[string]any{"prefersBorder": false}}
	s.AddResource(&mcp.Resource{
		URI: chartViewURI, Name: "chart", Title: "Glint chart", MIMEType: viewType, Size: int64(len(page)), Meta: meta,
		Description: "The page that draws Glint's charts in apps that support MCP Apps.",
	}, func(context.Context, *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
		return &mcp.ReadResourceResult{Contents: []*mcp.ResourceContents{{URI: chartViewURI, MIMEType: viewType, Text: page, Meta: meta}}}, nil
	})
}

// chartViewMeta links a tool to the page. The second name is the one that apps
// read before the extension was final.
func chartViewMeta() mcp.Meta {
	return mcp.Meta{"ui": map[string]any{"resourceUri": chartViewURI}, "ui/resourceUri": chartViewURI}
}

// chartData is what the page draws. It matches ShownData in website/src/mcp/data.ts.
type chartData struct {
	Name    string          `json:"name"`
	Config  json.RawMessage `json:"config"`
	Columns []chartColumn   `json:"columns"`
	// Rows is nil if there are too many to send, which RowCount then counts.
	Rows      [][]*string     `json:"rows"`
	RowCount  int             `json:"rowCount"`
	Truncated bool            `json:"truncated"`
	Colors    chartColors     `json:"colors"`
	URL       string          `json:"url"`
	TimeZone  string          `json:"timeZone"`
	Analysis  json.RawMessage `json:"analysis,omitempty"`
}

type chartColumn struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type chartColors struct {
	Light *chartColorSet `json:"light"`
	Dark  *chartColorSet `json:"dark"`
}

type chartColorSet struct {
	Palette  []string `json:"palette"`
	Positive string   `json:"positive"`
	Negative string   `json:"negative"`
}

func colorSet(set *glintv1.ChartColorSet) *chartColorSet {
	if set == nil {
		return nil
	}
	return &chartColorSet{set.Palette, set.Positive, set.Negative}
}

// showChart answers a tool whose method returns a ShownChart: a little for the
// model to read, and the whole chart for the page. An answer without a chart,
// such as the database's error, is as for any other tool.
func showChart(message proto.Message) *mcp.CallToolResult {
	shown, err := shownChart(message.ProtoReflect())
	if err != nil {
		return failure("Something went wrong in Glint. Try again.")
	}
	if shown == nil {
		return output(message)
	}
	data := chartData{
		Name: shown.Name, Config: json.RawMessage(shown.Config), Rows: [][]*string{},
		Colors: chartColors{colorSet(shown.Colors.GetLight()), colorSet(shown.Colors.GetDark())},
		URL:    shown.Url, TimeZone: shown.TimeZone, Analysis: json.RawMessage(shown.Analysis),
	}
	result := shown.Result
	if result == nil {
		result = &glintv1.QueryResult{}
	}
	data.RowCount, data.Truncated = len(result.Rows), result.Truncated
	for _, c := range result.Columns {
		data.Columns = append(data.Columns, chartColumn{c.Name, c.Type})
	}
	for _, row := range result.Rows {
		values := make([]*string, len(row.Values))
		for i, v := range row.Values {
			values[i] = v.Text
		}
		data.Rows = append(data.Rows, values)
	}
	size := func() int {
		text, err := toJSON(data)
		if err != nil {
			return maxChartBytes + 1
		}
		return len(text)
	}
	// The lines from Analyze go first: without them the chart is still right, and
	// says they're missing. Without some of its rows it would be wrong.
	if size() > maxChartBytes {
		data.Analysis = nil
	}
	rest, note := "The chart draws all of them.", "In an app that can show Glint's charts, the user now sees this chart, so don't draw it or list its values again. Otherwise, give them the url, which opens it in Glint."
	if size() > maxChartBytes {
		data.Rows = nil
		rest, note = "Use the matching run tool to read more.", fmt.Sprintf("The chart has too much data to show here, so the user doesn't see it: %d rows. Give them the url, which opens it in Glint, or aggregate more in the SQL and show it again.", data.RowCount)
	}
	rows := renderSomeRows(result, shownRows, shownRowBytes, rest)
	if len(result.Rows) == 0 {
		note = "The query returned no rows, so there's nothing to draw. " + note
	}
	answer := map[string]any{"name": shown.Name, "url": shown.Url, "result": rows, "note": note}
	rendered := render(message.ProtoReflect())
	for _, about := range []string{"context", "metric"} {
		if value, ok := rendered[about]; ok {
			answer[about] = value
		}
	}
	text, err := toJSON(answer)
	if err != nil {
		return failure("Something went wrong in Glint. Try again.")
	}
	return &mcp.CallToolResult{
		Meta:    mcp.Meta{chartKey: data},
		Content: []mcp.Content{&mcp.TextContent{Text: text}},
	}
}

// shownChart finds the ShownChart in a response, or nil if it has none.
func shownChart(m protoreflect.Message) (*glintv1.ShownChart, error) {
	var found protoreflect.Message
	m.Range(func(field protoreflect.FieldDescriptor, value protoreflect.Value) bool {
		if isShownChart(field) {
			found = value.Message()
		}
		return found == nil
	})
	if found == nil {
		return nil, nil
	}
	// Tool calls use dynamic messages, so turn it into the generated type.
	data, err := proto.Marshal(found.Interface())
	if err != nil {
		return nil, err
	}
	shown := &glintv1.ShownChart{}
	return shown, proto.Unmarshal(data, shown)
}

func isShownChart(field protoreflect.FieldDescriptor) bool {
	return field.Message() != nil && field.Message().FullName() == (&glintv1.ShownChart{}).ProtoReflect().Descriptor().FullName()
}
