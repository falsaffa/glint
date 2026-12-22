package mcpserver

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// chartConfigSchema is a copy of schemas/chart-config.v1.json, which is outside
// the Go module. `make generate` writes it.
//
//go:embed chart-config.v1.json
var chartConfigSchema []byte

// chartConfigs has the JSON Schema of each type of chart. The API checks only
// the outline of a config, because the website can't save a wrong one. An AI
// app can, so its configs are checked here.
type chartConfigs struct {
	types    []string
	raw      map[string]json.RawMessage
	resolved map[string]*jsonschema.Resolved
}

func newChartConfigs() (*chartConfigs, error) {
	var all struct {
		OneOf []json.RawMessage `json:"oneOf"`
	}
	if err := json.Unmarshal(chartConfigSchema, &all); err != nil {
		return nil, fmt.Errorf("read chart config schema: %w", err)
	}
	c := &chartConfigs{raw: map[string]json.RawMessage{}, resolved: map[string]*jsonschema.Resolved{}}
	for _, raw := range all.OneOf {
		var outline struct {
			Properties struct {
				Type struct {
					Const string `json:"const"`
				} `json:"type"`
			} `json:"properties"`
		}
		var s jsonschema.Schema
		if err := json.Unmarshal(raw, &outline); err != nil {
			return nil, fmt.Errorf("read chart config schema: %w", err)
		}
		if err := json.Unmarshal(raw, &s); err != nil {
			return nil, fmt.Errorf("read chart config schema: %w", err)
		}
		name := outline.Properties.Type.Const
		resolved, err := s.Resolve(nil)
		if err != nil || name == "" {
			return nil, fmt.Errorf("read chart config schema for type %q: %w", name, err)
		}
		c.types = append(c.types, name)
		c.raw[name], c.resolved[name] = raw, resolved
	}
	return c, nil
}

// check explains what is wrong with a config, if anything is.
func (c *chartConfigs) check(config map[string]any) error {
	name, _ := config["type"].(string)
	s, ok := c.resolved[name]
	if !ok {
		return problem("The chart config's type must be one of %s.", strings.Join(c.types, ", "))
	}
	if err := s.Validate(config); err != nil {
		return problem("The chart config isn't valid: %v. See get_chart_config_schema with type %q.", err, name)
	}
	return nil
}

func (c *chartConfigs) definition() *mcp.Tool {
	no := false
	return &mcp.Tool{
		Name:        "get_chart_config_schema",
		Description: "Returns the JSON Schema of the config for one type of chart. A config says which columns of the query result go where, and how the chart looks.",
		InputSchema: schema{
			"type": "object", "additionalProperties": false, "required": []string{"type"},
			"properties": schema{"type": schema{
				"type": "string", "enum": c.types,
				"description": "The type of chart. series is lines, bars, and areas.",
			}},
		},
		Annotations: &mcp.ToolAnnotations{Title: "Get chart config schema", ReadOnlyHint: true, DestructiveHint: &no, OpenWorldHint: &no},
	}
}

func (c *chartConfigs) call(_ context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	var in struct {
		Type string `json:"type"`
	}
	if len(req.Params.Arguments) > 0 {
		if err := json.Unmarshal(req.Params.Arguments, &in); err != nil {
			return failure("The arguments must be a JSON object."), nil
		}
	}
	raw, ok := c.raw[in.Type]
	if !ok {
		return failure("type must be one of " + strings.Join(c.types, ", ") + "."), nil
	}
	text, err := toJSON(raw)
	if err != nil {
		return nil, err
	}
	return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: text}}}, nil
}
