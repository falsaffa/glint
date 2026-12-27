package contexts

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"connectrpc.com/connect"
	"github.com/google/uuid"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/analysis"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/filters"
)

const (
	maxNameLength = 100
	maxTextLength = 1000
	maxOtherNames = 20
	maxTables     = 50
)

var typesFromProto = map[glintv1.ContextType]Type{
	glintv1.ContextType_CONTEXT_TYPE_GLOSSARY: Glossary, glintv1.ContextType_CONTEXT_TYPE_SEGMENT: SegmentOf,
	glintv1.ContextType_CONTEXT_TYPE_METRIC: Metric, glintv1.ContextType_CONTEXT_TYPE_NOTE: Note,
	glintv1.ContextType_CONTEXT_TYPE_PREFERENCE: Preference,
}

// check tidies and checks what someone wants to save, and runs its SQL. old is
// what's saved now, whose unchanged SQL isn't run again: a database that's
// down shouldn't stop someone from correcting a meaning. What old has for
// connections that they can't query, which they never saw, stays. Its
// attachments have to be read in full.
func (s *Service) check(ctx context.Context, v viewer, in *glintv1.ContextInput, old Content) (Content, error) {
	c := Content{Type: typesFromProto[in.GetType()], Everywhere: in.GetEverywhere()}
	if c.Type == "" {
		return c, invalid("Choose a type.")
	}
	var err error
	if c.Name, err = cleanName(in.Name); err != nil {
		return c, err
	}
	have := map[string]bool{sameName(c.Name): true}
	for _, name := range in.OtherNames {
		if name, err = cleanName(name); err != nil {
			return c, err
		}
		if !have[sameName(name)] {
			have[sameName(name)] = true
			c.OtherNames = append(c.OtherNames, name)
		}
	}
	if len(c.OtherNames) > maxOtherNames {
		return c, invalid(fmt.Sprintf("Use at most %d other names.", maxOtherNames))
	}
	if c.Meaning, err = cleanText(in.Meaning, "meaning"); err != nil {
		return c, err
	}
	if c.Meaning == "" {
		return c, invalid("Write what it means.")
	}

	switch {
	case c.Everywhere && len(in.ConnectionIds) > 0:
		return c, invalid("Choose either everywhere or some connections, not both.")
	case !c.Everywhere && len(in.ConnectionIds) == 0:
		return c, invalid("Choose where it applies: everywhere, or on which connections.")
	}
	for _, id := range in.ConnectionIds {
		if v.names[id] == "" {
			return c, fail("save context", ErrNoConnection)
		}
		if !slices.Contains(c.Connections, id) {
			c.Connections = append(c.Connections, id)
		}
	}

	kept := v.unseen(old, c)
	switch {
	case c.Type == SegmentOf && len(in.Segments)+len(kept.Segments) == 0:
		return c, invalid("Add a condition for at least one connection. Without one, it's a glossary entry.")
	case c.Type != SegmentOf && len(in.Segments) > 0:
		return c, invalid("Only a segment has a condition.")
	case c.Type == Metric && len(in.Charts)+len(kept.Charts) == 0:
		return c, invalid("Add a chart for at least one connection. Without one, it's a glossary entry.")
	case c.Type != Metric && len(in.Charts) > 0:
		return c, invalid("Only a metric has a chart.")
	case c.Type != Note && len(in.Tables) > 0:
		return c, invalid("Only a note names its tables.")
	case len(in.Tables)+len(kept.Tables) > maxTables:
		return c, invalid(fmt.Sprintf("Name at most %d tables.", maxTables))
	}
	used := map[string]bool{}
	for _, seg := range in.Segments {
		if err := c.take(v, used, seg.ConnectionId, "condition"); err != nil {
			return c, err
		}
		checked, err := s.checkSegment(ctx, seg, old)
		if err != nil {
			return c, err
		}
		c.Segments = append(c.Segments, checked)
		c.Tables = append(c.Tables, checked.Table)
	}
	for _, chart := range in.Charts {
		if err := c.take(v, used, chart.ConnectionId, "chart"); err != nil {
			return c, err
		}
		checked, tables, err := s.checkChart(ctx, chart, old)
		if err != nil {
			return c, err
		}
		c.Charts = append(c.Charts, checked)
		c.Tables = append(c.Tables, tables...)
	}
	for _, t := range in.Tables {
		if uuid.Validate(t.ConnectionId) != nil || !c.appliesOn(t.ConnectionId) {
			return c, invalid("Each table has to be on a connection that the note applies to.")
		}
		if !v.canQuery(t.ConnectionId) {
			return c, errCantQueryDatabase
		}
		table := Table{ConnectionID: t.ConnectionId}
		// One that's gone can stay, and asks for attention.
		if i := slices.IndexFunc(old.Tables, func(o Table) bool { return o.ConnectionID == t.ConnectionId && o.String() == t.Table }); i >= 0 {
			table = old.Tables[i]
		} else {
			found, err := s.findTable(ctx, t.ConnectionId, t.Table)
			if err != nil {
				return c, err
			}
			table.Schema, table.Name = found.Schema, found.Name
		}
		if !slices.Contains(c.Tables, table) {
			c.Tables = append(c.Tables, table)
		}
	}
	c.Segments, c.Charts, c.Tables = append(c.Segments, kept.Segments...), append(c.Charts, kept.Charts...), append(c.Tables, kept.Tables...)
	c.sort()
	c.Attachments, err = s.checkAttachments(ctx, v, in.Attachments, old.Attachments)
	return c, err
}

// unseen is what old has for connections that the user can't query, as far as
// the new type and place still fit it.
func (v viewer) unseen(old, c Content) Content {
	var out Content
	hidden := func(connectionID string) bool {
		return !v.canQuery(connectionID) && (connectionID == "" || c.appliesOn(connectionID))
	}
	if old.Type != c.Type {
		return out
	}
	for _, seg := range old.Segments {
		if hidden(seg.ConnectionID) {
			out.Segments = append(out.Segments, seg)
		}
	}
	for _, chart := range old.Charts {
		if hidden(chart.ConnectionID) {
			out.Charts = append(out.Charts, chart)
		}
	}
	for _, t := range old.Tables {
		if hidden(t.ConnectionID) {
			out.Tables = append(out.Tables, t)
		}
	}
	return out
}

// sort puts what has no order of its own in one, so that two versions differ
// only by what changed.
func (c *Content) sort() {
	slices.Sort(c.Connections)
	slices.SortStableFunc(c.Segments, func(a, b Segment) int { return strings.Compare(a.ConnectionID, b.ConnectionID) })
	slices.SortStableFunc(c.Charts, func(a, b Chart) int { return strings.Compare(a.ConnectionID, b.ConnectionID) })
	slices.SortFunc(c.Tables, func(a, b Table) int {
		return cmp.Or(strings.Compare(a.ConnectionID, b.ConnectionID), strings.Compare(a.Schema, b.Schema), strings.Compare(a.Name, b.Name))
	})
}

// errCantQueryDatabase is for SQL or tables of a connection that the user can't query.
var errCantQueryDatabase = auth.Tell(connect.CodePermissionDenied, "You can't query this database. Ask an admin for Can query on it.")

// take refuses SQL for a connection that has some already, or that the entry
// doesn't apply to.
func (c Content) take(v viewer, used map[string]bool, connectionID, what string) error {
	switch {
	case connectionID == "":
		return invalid(fmt.Sprintf("Choose a connection for each %s, or remove it.", what))
	case uuid.Validate(connectionID) != nil:
		return fail("save context", ErrNoConnection)
	case !v.canQuery(connectionID):
		return errCantQueryDatabase
	case used[connectionID]:
		return invalid(fmt.Sprintf("Each connection can have only one %s.", what))
	case !c.appliesOn(connectionID):
		return invalid(fmt.Sprintf("There's a %s for a connection that this doesn't apply to. Add the connection, or remove the %s.", what, what))
	}
	used[connectionID] = true
	return nil
}

func (s *Service) checkSegment(ctx context.Context, in *glintv1.ContextSegment, old Content) (Segment, error) {
	condition := strings.TrimSpace(in.Condition)
	if condition == "" {
		return Segment{}, invalid("Write the condition.")
	}
	if len(condition) > charts.MaxSQLSize {
		return Segment{}, invalid("Use a condition of at most 100 KB.")
	}
	if i := slices.IndexFunc(old.Segments, func(o Segment) bool {
		return o.ConnectionID == in.ConnectionId && o.String() == in.Table && o.Condition == condition
	}); i >= 0 {
		return old.Segments[i], nil
	}
	table, err := s.findTable(ctx, in.ConnectionId, in.Table)
	if err != nil {
		return Segment{}, err
	}
	if err := s.Connections.CheckCondition(ctx, in.ConnectionId, table, condition); err != nil {
		return Segment{}, err
	}
	return Segment{Table: Table{in.ConnectionId, table.Schema, table.Name}, Condition: condition}, nil
}

// checkChart also returns the tables that the chart's SQL reads.
func (s *Service) checkChart(ctx context.Context, in *glintv1.ContextChart, old Content) (Chart, []Table, error) {
	if err := charts.CheckSQL(in.Query); err != nil {
		return Chart{}, nil, err
	}
	if err := charts.CheckConfig(in.Config); err != nil {
		return Chart{}, nil, err
	}
	list, err := charts.ReadFilters(in.Filters)
	if err != nil {
		return Chart{}, nil, err
	}
	chart := Chart{ConnectionID: in.ConnectionId, SQL: in.Query, Config: in.Config, Filters: list, AddsUp: in.AddsUp}
	if i := slices.IndexFunc(old.Charts, func(o Chart) bool {
		return o.ConnectionID == chart.ConnectionID && o.SQL == chart.SQL && sameJSON(o.Config, chart.Config) && sameFilters(o.Filters, chart.Filters)
	}); i >= 0 {
		chart.Period = old.Charts[i].Period
		var tables []Table
		for _, t := range old.Tables {
			if t.ConnectionID == chart.ConnectionID {
				tables = append(tables, t)
			}
		}
		return chart, tables, nil
	}
	if err := charts.CheckTargets(ctx, s.Connections, in.ConnectionId, in.Query, list); err != nil {
		if errors.Is(err, charts.ErrNoConnection) {
			err = ErrNoConnection
		}
		return Chart{}, nil, fail("save context", err)
	}
	// The rows are only for checking the chart against. They aren't kept.
	result, queryErr, err := s.Connections.Run(ctx, in.ConnectionId, in.Query, nil)
	if err != nil {
		return Chart{}, nil, fail("save context", err)
	}
	if queryErr != nil {
		message := queryErr.Message
		if queryErr.Hint != "" {
			message += " " + queryErr.Hint
		}
		return Chart{}, nil, invalid("The chart's SQL doesn't run: " + message)
	}
	if err := charts.CheckColumns(in.Config, result); err != nil {
		return Chart{}, nil, err
	}
	facts, err := s.facts(ctx, chart, result, analysis.MetricRequest{})
	if err != nil {
		return Chart{}, nil, fail("save context", err)
	}
	chart.Period = facts.Length
	reader, err := s.Connections.Reader(ctx, in.ConnectionId)
	if err != nil {
		return Chart{}, nil, fail("save context", err)
	}
	var tables []Table
	// Without them, the metric still answers questions, but isn't a hint.
	if reading, ok := filters.Read(reader.Dialect, in.Query, reader.Tables); ok {
		for _, t := range reading.Tables {
			tables = append(tables, Table{in.ConnectionId, t.Schema, t.Name})
		}
	}
	return chart, tables, nil
}

func (s *Service) findTable(ctx context.Context, connectionID, name string) (filters.Table, error) {
	if strings.TrimSpace(name) == "" {
		return filters.Table{}, invalid("Choose a table.")
	}
	reader, err := s.Connections.Reader(ctx, connectionID)
	if errors.Is(err, connections.ErrNotFound) {
		err = ErrNoConnection
	}
	if err != nil {
		return filters.Table{}, fail("find table", err)
	}
	return reader.Table(name)
}

func cleanName(name string) (string, error) {
	name = strings.Join(strings.Fields(name), " ")
	switch {
	case name == "":
		return "", invalid("Enter a name.")
	case utf8.RuneCountInString(name) > maxNameLength:
		return "", invalid(fmt.Sprintf("Use names of at most %d characters.", maxNameLength))
	case strings.ContainsFunc(name, unicode.IsControl):
		return "", invalid("Use names without control characters.")
	}
	return name, nil
}

func cleanText(text, what string) (string, error) {
	text = strings.TrimSpace(strings.ReplaceAll(text, "\r\n", "\n"))
	switch {
	case utf8.RuneCountInString(text) > maxTextLength:
		return "", invalid(fmt.Sprintf("Use a %s of at most 1,000 characters.", what))
	case strings.ContainsFunc(text, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }):
		return "", invalid(fmt.Sprintf("Use a %s without control characters.", what))
	}
	return text, nil
}

func sameJSON(a, b string) bool {
	var x, y any
	return json.Unmarshal([]byte(a), &x) == nil && json.Unmarshal([]byte(b), &y) == nil && reflect.DeepEqual(x, y)
}

func sameFilters(a, b []charts.Filter) bool {
	return slices.EqualFunc(a, b, func(x, y charts.Filter) bool { return reflect.DeepEqual(x, y) })
}
