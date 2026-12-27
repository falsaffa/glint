package connections

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/bigquery"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse"
)

// FindFilters reads SQL for conditions a filter can change. It doesn't run it.
func (s *Service) FindFilters(ctx context.Context, req *connect.Request[glintv1.FindFiltersRequest]) (*connect.Response[glintv1.FindFiltersResponse], error) {
	if err := auth.RequireQueries(ctx); err != nil {
		return nil, err
	}
	// The connection is optional, but its schema is read only for those who can query it.
	if req.Msg.ConnectionId != "" {
		if _, err := s.queryable(ctx, req.Msg.ConnectionId); err != nil {
			return nil, fail("find filters", err)
		}
	}
	sql := req.Msg.Query
	found, err := s.FindTargets(ctx, req.Msg.ConnectionId, sql)
	if err != nil {
		return nil, fail("find filters", err)
	}
	res := &glintv1.FindFiltersResponse{Unreadable: found.Unreadable}
	chars := charOffsets(sql)
	for _, t := range found.Targets {
		out := &glintv1.FilterTarget{
			Target: t.Key, Place: t.Place, Column: t.Column, ColumnName: t.ColumnName, WrittenQuery: t.WrittenSQL,
			Kind: KindToProto[t.Kind], Written: TimeRangeToProto(t.Written), WrittenText: TextValuesToProto(t.WrittenText),
			WrittenNumber: NumberRangeToProto(t.WrittenNumber), WrittenBoolean: BoolValueToProto(t.WrittenBool),
			WrittenGrain: GrainToProto(t.WrittenGrain),
		}
		for _, u := range t.Units {
			out.GrainUnits = append(out.GrainUnits, grainsToProto[u])
		}
		for _, c := range t.Conditions {
			out.Ranges = append(out.Ranges, &glintv1.TextRange{Start: chars(c.Start), End: chars(c.End)})
		}
		res.Targets = append(res.Targets, out)
	}
	return connect.NewResponse(res), nil
}

// MaxFilterValues is the most values ListFilterValues returns.
const MaxFilterValues = 500

// ListFilterValues reads the values a text target's column holds, for SQL
// being written. Saved charts and dashboards list theirs through their own
// services, which call ListValues with the SQL they saved.
func (s *Service) ListFilterValues(ctx context.Context, req *connect.Request[glintv1.ListFilterValuesRequest]) (*connect.Response[glintv1.ListFilterValuesResponse], error) {
	if _, err := s.queryable(ctx, req.Msg.ConnectionId); err != nil {
		s.refused(ctx, err, glintv1.AuditAction_AUDIT_ACTION_VALUES_LISTED, req.Msg.ConnectionId, req.Msg.Query, nil)
		return nil, fail("list filter values", err)
	}
	res, err := s.ListValues(ctx, req.Msg.ConnectionId, req.Msg.Query, req.Msg.Target)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(res), nil
}

// ListValues reads the values a text target's column holds. It builds its own
// SQL from names in the synced schema, never from the SQL it's given, and runs
// it read-only. The values go back to the person; they aren't kept.
func (s *Service) ListValues(ctx context.Context, connectionID, sql, key string) (*glintv1.ListFilterValuesResponse, error) {
	conn, err := s.get(ctx, connectionID)
	if err != nil {
		return nil, fail("list filter values", err)
	}
	found, err := s.FindTargets(ctx, conn.ID, sql)
	if err != nil {
		return nil, fail("list filter values", err)
	}
	var target *filters.Target
	for i := range found.Targets {
		if found.Targets[i].Key == key {
			target = &found.Targets[i]
		}
	}
	switch {
	case target == nil:
		return nil, invalid("These conditions aren't in the SQL any more.")
	case target.Kind != filters.Text:
		return nil, invalid("Glint lists values only for text filters.")
	case target.Source == nil:
		return &glintv1.ListFilterValuesResponse{}, nil
	}
	query, wait := valuesSQL(*target.Source, MaxFilterValues+1), 5*time.Second
	switch conn.dialect() {
	case filters.BigQuery:
		// Even a small query takes BigQuery a second or two.
		query, wait = bigQueryValuesSQL(*target.Source, MaxFilterValues+1), 15*time.Second
	case filters.ClickHouse:
		query = clickHouseValuesSQL(*target.Source, MaxFilterValues+1)
	}
	limits := source.Limits{Duration: wait, Rows: MaxFilterValues + 1, Bytes: s.Limits.Bytes}
	running := s.startQuery(ctx, conn, audit.Query{
		Action: glintv1.AuditAction_AUDIT_ACTION_VALUES_LISTED, SQL: query, Detail: target.Source.Table.Name + "." + target.Source.Column,
	})
	result, waited, err := s.Store.query(ctx, conn, query, nil, limits)
	running.Waited(waited)
	endQuery(ctx, running, result.Count(), err)
	var queryErr *source.QueryError
	if errors.As(err, &queryErr) {
		return nil, tell(connect.CodeFailedPrecondition, "Glint couldn't read this column's values: "+queryErr.Message)
	}
	if err != nil {
		return nil, fail("list filter values", err)
	}
	res := &glintv1.ListFilterValuesResponse{FromColumn: true, More: result.Truncated}
	for _, row := range result.Rows {
		if len(res.Values) == MaxFilterValues {
			res.More = true
			break
		}
		if len(row) == 1 && row[0] != nil {
			res.Values = append(res.Values, *row[0])
		}
	}
	return res, nil
}

// valuesSQL reads a column's distinct values, from names that are quoted.
func valuesSQL(src filters.Source, limit int) string {
	column := pgx.Identifier{src.Column}.Sanitize()
	return fmt.Sprintf("SELECT DISTINCT %s::text FROM %s WHERE %s IS NOT NULL ORDER BY 1 LIMIT %d",
		column, pgx.Identifier{src.Table.Schema, src.Table.Name}.Sanitize(), column, limit)
}

// bigQueryValuesSQL is valuesSQL for BigQuery, whose names can't have
// backticks in them. A column can be a field of a record, such as device.category.
func bigQueryValuesSQL(src filters.Source, limit int) string {
	quote := func(name string) string { return "`" + strings.NewReplacer("`", "", `\`, "").Replace(name) + "`" }
	column := quote(src.Column)
	if strings.Contains(src.Column, ".") {
		column = strings.ReplaceAll(column, ".", "`.`")
	}
	return fmt.Sprintf("SELECT DISTINCT CAST(%s AS STRING) FROM %s WHERE %s IS NOT NULL ORDER BY 1 LIMIT %d",
		column, quote(src.Table.Schema+"."+src.Table.Name), column, limit)
}

// clickHouseValuesSQL is valuesSQL for ClickHouse.
func clickHouseValuesSQL(src filters.Source, limit int) string {
	column, table := clickhouse.QuoteName(src.Column), filters.QuoteTable(filters.ClickHouse, src.Table)
	return fmt.Sprintf("SELECT DISTINCT toString(%s) FROM %s WHERE %s IS NOT NULL ORDER BY 1 LIMIT %d", column, table, column, limit)
}

// charOffsets converts byte offsets in s into offsets in Unicode characters.
func charOffsets(s string) func(int) int32 {
	return func(b int) int32 { return int32(utf8.RuneCountInString(s[:b])) }
}

// KindToProto writes a filter kind for the API.
var KindToProto = map[filters.Kind]glintv1.FilterKind{
	filters.Date: glintv1.FilterKind_FILTER_KIND_DATE, filters.Text: glintv1.FilterKind_FILTER_KIND_TEXT,
	filters.Number: glintv1.FilterKind_FILTER_KIND_NUMBER, filters.Boolean: glintv1.FilterKind_FILTER_KIND_BOOLEAN,
	filters.Grain: glintv1.FilterKind_FILTER_KIND_TIME_GRAIN,
}

// KindFromProto reads a filter kind from the API. Unspecified is a date, as
// in filters saved before there were kinds. ok is false for a kind Glint
// doesn't know.
func KindFromProto(k glintv1.FilterKind) (kind filters.Kind, ok bool) {
	if k == glintv1.FilterKind_FILTER_KIND_UNSPECIFIED {
		return filters.Date, true
	}
	for kind, p := range KindToProto {
		if p == k {
			return kind, true
		}
	}
	return "", false
}

// TextValuesToProto writes a list of values for the API. Nil stays nil.
func TextValuesToProto(v *filters.TextValues) *glintv1.TextValues {
	if v == nil {
		return nil
	}
	return &glintv1.TextValues{Values: v.Values, Negated: v.Negated}
}

// NumberRangeToProto writes a range of numbers for the API. Nil stays nil.
func NumberRangeToProto(r *filters.NumberRange) *glintv1.NumberRange {
	if r == nil {
		return nil
	}
	bound := func(b *filters.NumberBound) *glintv1.NumberBound {
		if b == nil {
			return nil
		}
		return &glintv1.NumberBound{Value: b.Value, Inclusive: b.Inclusive}
	}
	return &glintv1.NumberRange{From: bound(r.From), To: bound(r.To)}
}

// BoolValueToProto writes true or false for the API. Nil stays nil.
func BoolValueToProto(v *filters.BoolValue) *glintv1.BoolValue {
	if v == nil {
		return nil
	}
	return &glintv1.BoolValue{Value: v.Value, OrEmpty: v.OrEmpty}
}

// GrainToProto writes a time grain's unit for the API. One Glint has no word
// for stays nil.
func GrainToProto(u filters.Unit) *glintv1.TimeGrain {
	unit, ok := grainsToProto[u]
	if !ok {
		return nil
	}
	return &glintv1.TimeGrain{Unit: unit}
}

var grainsToProto = map[filters.Unit]glintv1.GrainUnit{
	filters.Second: glintv1.GrainUnit_GRAIN_UNIT_SECOND, filters.Minute: glintv1.GrainUnit_GRAIN_UNIT_MINUTE,
	filters.Hour: glintv1.GrainUnit_GRAIN_UNIT_HOUR, filters.Day: glintv1.GrainUnit_GRAIN_UNIT_DAY,
	filters.Week: glintv1.GrainUnit_GRAIN_UNIT_WEEK, filters.Month: glintv1.GrainUnit_GRAIN_UNIT_MONTH,
	filters.Quarter: glintv1.GrainUnit_GRAIN_UNIT_QUARTER, filters.Year: glintv1.GrainUnit_GRAIN_UNIT_YEAR,
}

var unitsToProto = map[filters.Unit]glintv1.TimeUnit{
	filters.Day: glintv1.TimeUnit_TIME_UNIT_DAY, filters.Week: glintv1.TimeUnit_TIME_UNIT_WEEK,
	filters.Month: glintv1.TimeUnit_TIME_UNIT_MONTH, filters.Quarter: glintv1.TimeUnit_TIME_UNIT_QUARTER,
	filters.Year: glintv1.TimeUnit_TIME_UNIT_YEAR,
}

var kindsToProto = map[filters.RelativeKind]glintv1.RelativeKind{
	filters.Last: glintv1.RelativeKind_RELATIVE_KIND_LAST, filters.This: glintv1.RelativeKind_RELATIVE_KIND_THIS,
	filters.Previous: glintv1.RelativeKind_RELATIVE_KIND_PREVIOUS,
}

// TimeRangeToProto writes a period for the API. A nil period stays nil.
func TimeRangeToProto(r *filters.Range) *glintv1.TimeRange {
	switch {
	case r == nil:
		return nil
	case r.AllTime:
		return &glintv1.TimeRange{Range: &glintv1.TimeRange_AllTime{AllTime: &glintv1.AllTime{}}}
	case r.Relative != nil:
		return &glintv1.TimeRange{Range: &glintv1.TimeRange_Relative{Relative: &glintv1.RelativeRange{
			Kind: kindsToProto[r.Relative.Kind], Count: int32(r.Relative.Count), Unit: unitsToProto[r.Relative.Unit],
		}}}
	}
	bound := func(b *filters.Bound) *glintv1.TimeBound {
		if b == nil {
			return nil
		}
		return &glintv1.TimeBound{Value: b.Value, Inclusive: b.Inclusive}
	}
	return &glintv1.TimeRange{Range: &glintv1.TimeRange_Absolute{Absolute: &glintv1.AbsoluteRange{From: bound(r.From), To: bound(r.To)}}}
}

// FindTargets reads sql for the conditions a filter can change, using the
// connection's synced schema. An empty connectionID reads it without one.
func (s *Service) FindTargets(ctx context.Context, connectionID, sql string) (filters.Result, error) {
	var (
		tables  filters.Tables
		dialect = filters.Postgres
	)
	if connectionID != "" {
		conn, err := s.get(ctx, connectionID)
		if err != nil {
			return filters.Result{}, err
		}
		dialect = conn.dialect()
		if tables, err = s.tables(ctx, conn); err != nil {
			return filters.Result{}, err
		}
	}
	return filters.Find(dialect, sql, tables), nil
}

// tables are the column types of a connection's synced schema, for filters.
func (s *Service) tables(ctx context.Context, conn Connection) (filters.Tables, error) {
	stored, err := s.Store.Schema(ctx, conn.ID)
	if err != nil {
		return nil, err
	}
	tables := filters.Tables{}
	for _, t := range stored {
		columns := make(map[string]string, len(t.Columns))
		for _, c := range t.Columns {
			columns[c.Name] = c.Type
		}
		tables[filters.Table{Schema: t.Schema, Name: t.Name}] = columns
		if cfg, ok := conn.Source.(bigquery.Config); ok {
			tables[filters.Table{Schema: cfg.Project + "." + t.Schema, Name: t.Name}] = columns
		}
	}
	if cfg, ok := conn.Source.(clickhouse.Config); ok {
		tables[filters.Table{Schema: cfg.Database}] = nil
	}
	return tables, nil
}

// dialect is the kind of SQL a connection takes.
func (c Connection) dialect() filters.Dialect {
	switch c.Source.(type) {
	case bigquery.Config:
		return filters.BigQuery
	case clickhouse.Config:
		return filters.ClickHouse
	}
	return filters.Postgres
}

// applyFilters puts filter values into sql. Values become parameters, which
// are written once the database says what type each column is.
func (s *Service) applyFilters(ctx context.Context, conn Connection, sql string, values []*glintv1.FilterValue) (string, []source.Param, error) {
	if len(values) == 0 {
		return sql, nil, nil
	}
	loc, err := time.LoadLocation(conn.TimeZone)
	if err != nil {
		return "", nil, fmt.Errorf("time zone of connection %s: %w", conn.ID, err)
	}
	var in []filters.Value
	for _, v := range values {
		value, err := ValueFromProto(v)
		if err != nil {
			return "", nil, err
		}
		in = append(in, value)
	}
	tables, err := s.tables(ctx, conn)
	if err != nil {
		return "", nil, err
	}
	applied, err := filters.Apply(conn.dialect(), sql, tables, in, s.now(), loc)
	if err != nil {
		return "", nil, err
	}
	if len(applied.Unsure) > 0 {
		switch cfg := conn.Source.(type) {
		case bigquery.Config:
			err = findTypes(ctx, cfg, sql, &applied)
		case clickhouse.Config:
			err = s.askTypes(ctx, conn, cfg, &applied)
		}
		if err != nil {
			return "", nil, err
		}
	}
	var params []source.Param
	for _, p := range applied.Params {
		params = append(params, source.Param{Type: p.Type, Format: func(typ source.Type) (source.Value, error) { return p.Format(typ, loc) }})
	}
	return applied.SQL, params, nil
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// LocalNow is the time now on the clock of a connection's time zone.
func (s *Service) LocalNow(ctx context.Context, connectionID string) (time.Time, error) {
	conn, err := s.get(ctx, connectionID)
	if err != nil {
		return time.Time{}, fail("read time zone", err)
	}
	loc, err := time.LoadLocation(conn.TimeZone)
	if err != nil {
		return time.Time{}, fmt.Errorf("time zone of connection %s: %w", conn.ID, err)
	}
	return s.now().In(loc), nil
}

// findTypes asks BigQuery which type of time the columns hold that neither the
// schema nor the SQL gives away. Its checks are free, and run nothing.
func findTypes(ctx context.Context, cfg bigquery.Config, sql string, applied *filters.Applied) error {
	var (
		wg       sync.WaitGroup
		mu       sync.Mutex
		firstErr error
		accepted = make([][]bool, len(applied.Unsure))
	)
	accepts := func(sql string, out *bool) {
		wg.Go(func() {
			ok, err := cfg.Accepts(ctx, sql)
			mu.Lock()
			defer mu.Unlock()
			*out = ok
			if err != nil && firstErr == nil {
				firstErr = err
			}
		})
	}
	// Without filters, the SQL may have a mistake of its own.
	valid := false
	accepts(sql, &valid)
	for i, u := range applied.Unsure {
		accepted[i] = make([]bool, len(u.Tests))
		for j, test := range u.Tests {
			accepts(test.SQL, &accepted[i][j])
		}
	}
	wg.Wait()
	if firstErr != nil {
		return firstErr
	}
	for i, u := range applied.Unsure {
		typ := source.Date
		if j := slices.Index(accepted[i], true); j >= 0 {
			typ = u.Tests[j].Type
		} else if valid {
			return u.Failure
		}
		for _, p := range u.Params {
			applied.Params[p].Type = typ
		}
	}
	return nil
}

// askTypes asks ClickHouse which type of time the columns hold that neither the
// schema nor the SQL gives away. It compares any two without a word, so a
// wrong guess would leave out rows.
func (s *Service) askTypes(ctx context.Context, conn Connection, cfg clickhouse.Config, applied *filters.Applied) error {
	var asks []string
	for _, u := range applied.Unsure {
		asks = append(asks, u.Ask)
	}
	types, err := s.Store.typesAsked(ctx, conn, cfg, asks, s.Limits)
	if err != nil {
		return err
	}
	for i, u := range applied.Unsure {
		typ := filters.TimeType(types[i])
		if typ == source.Unknown {
			return u.Not(types[i])
		}
		for _, p := range u.Params {
			applied.Params[p].Type = typ
		}
	}
	return nil
}

// validTimeZone reports whether tz is an IANA time zone Glint knows.
func validTimeZone(tz string) bool {
	if tz == "" || tz == "Local" || len(tz) > 64 {
		return false
	}
	_, err := time.LoadLocation(tz)
	return err == nil
}

// ValueFromProto reads a filter value of any kind from the API.
func ValueFromProto(v *glintv1.FilterValue) (filters.Value, error) {
	value := filters.Value{Name: v.Name, Targets: v.Targets}
	switch x := v.Value.(type) {
	case *glintv1.FilterValue_Time:
		r, err := TimeRangeFromProto(x.Time)
		if err != nil {
			return filters.Value{}, err
		}
		value.Range = r
	case *glintv1.FilterValue_Text:
		value.Text = &filters.TextValues{Values: x.Text.GetValues(), Negated: x.Text.GetNegated()}
	case *glintv1.FilterValue_Number:
		bound := func(b *glintv1.NumberBound) *filters.NumberBound {
			if b == nil {
				return nil
			}
			return &filters.NumberBound{Value: b.Value, Inclusive: b.Inclusive}
		}
		value.Number = &filters.NumberRange{From: bound(x.Number.GetFrom()), To: bound(x.Number.GetTo())}
	case *glintv1.FilterValue_Boolean:
		value.Bool = &filters.BoolValue{Value: x.Boolean.GetValue(), OrEmpty: x.Boolean.GetOrEmpty()}
	case *glintv1.FilterValue_Grain:
		for unit, p := range grainsToProto {
			if p == x.Grain.GetUnit() {
				value.Grain = unit
			}
		}
		if value.Grain == "" {
			return filters.Value{}, &filters.Error{Message: "A time grain needs a unit of time, from second to year."}
		}
	case *glintv1.FilterValue_Any:
		value.Any = true
	default:
		return filters.Value{}, &filters.Error{Message: "A filter value needs a period, or another value of its kind."}
	}
	return value, nil
}

// TimeRangeFromProto reads a period from the API.
func TimeRangeFromProto(r *glintv1.TimeRange) (filters.Range, error) {
	invalid := &filters.Error{Message: "A filter value needs a period."}
	switch {
	case r.GetAllTime() != nil:
		return filters.Range{AllTime: true}, nil
	case r.GetAbsolute() != nil:
		bound := func(b *glintv1.TimeBound) *filters.Bound {
			if b == nil {
				return nil
			}
			return &filters.Bound{Value: b.Value, Inclusive: b.Inclusive}
		}
		return filters.Range{From: bound(r.GetAbsolute().From), To: bound(r.GetAbsolute().To)}, nil
	case r.GetRelative() != nil:
		rel := r.GetRelative()
		out := &filters.Relative{Count: int(rel.Count)}
		for k, v := range kindsToProto {
			if v == rel.Kind {
				out.Kind = k
			}
		}
		for k, v := range unitsToProto {
			if v == rel.Unit {
				out.Unit = k
			}
		}
		if out.Kind == "" || out.Unit == "" {
			return filters.Range{}, invalid
		}
		return filters.Range{Relative: out}, nil
	}
	return filters.Range{}, invalid
}
