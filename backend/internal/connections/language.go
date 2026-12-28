package connections

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/bigquery"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse"
	"github.com/falsaffa/glint/backend/internal/source/mongodb"
)

// A language is how a kind of connection is queried. Only this file asks which
// kind a connection is about its queries: the rest of the package asks its
// language. Postgres, BigQuery, and ClickHouse have three languages over SQL.
type language interface {
	// word is what people call its queries, such as "SQL".
	word() string
	// find reads a query for the conditions a filter can change.
	find(query string, tables filters.Tables) filters.Result
	// read reads which tables a query reads, and its conditions.
	read(query string, tables filters.Tables) (filters.Reading, bool)
	// readCondition reads a segment's condition on one table.
	readCondition(table filters.Table, condition string, tables filters.Tables) (filters.Condition, error)
	// apply puts filter values into a query, as parameters. ask asks the
	// database what types columns hold, when the language needs it to.
	apply(ctx context.Context, query string, tables filters.Tables, values []filters.Value, now time.Time, loc *time.Location, ask asker) (filters.Applied, error)
	// valuesQuery reads a column's distinct values, and says how long to wait for them.
	valuesQuery(src filters.Source, limit int) (string, time.Duration)
	// checkCondition sees whether the database takes a condition on a table,
	// reading no rows. run runs a query that returns none.
	checkCondition(ctx context.Context, table filters.Table, condition string, run func(query string) error) error
	// countQuery counts a table's rows, and those that a condition matches, in
	// two columns. engine is how the table stores its rows, if the database says.
	countQuery(table filters.Table, engine, condition string) string
	// alsoNamed lists the other names that a query can give a table.
	alsoNamed(table filters.Table) []filters.Table
	// home is the database whose tables a query can name on their own, when
	// the connection says which. Empty otherwise.
	home() string
	// hasSteps says whether its queries are stages, which can be read as steps.
	hasSteps() bool
	// conditionHelp says what a segment's condition is, for one that's more.
	conditionHelp() string
	// queryFormat says how its queries are written, for AI apps, when that isn't SQL.
	queryFormat() string
}

// asker asks a database what type each column in asks holds, in their order.
type asker func(asks []string) ([]string, error)

// language is the one this connection is queried in.
func (c Connection) language() language {
	switch cfg := c.Source.(type) {
	case bigquery.Config:
		return googleSQL{cfg: cfg}
	case clickhouse.Config:
		return clickHouseSQL{cfg: cfg}
	case mongodb.Config:
		return mongoPipeline{zone: c.TimeZone}
	}
	return postgresSQL{}
}

// postgresSQL is PostgreSQL's own SQL.
type postgresSQL struct{}

func (postgresSQL) word() string { return "SQL" }

func (postgresSQL) find(query string, tables filters.Tables) filters.Result {
	return filters.Find(filters.Postgres, query, tables)
}

func (postgresSQL) read(query string, tables filters.Tables) (filters.Reading, bool) {
	return filters.Read(filters.Postgres, query, tables)
}

func (postgresSQL) readCondition(table filters.Table, condition string, tables filters.Tables) (filters.Condition, error) {
	return filters.ReadCondition(filters.Postgres, table, condition, tables)
}

func (postgresSQL) apply(_ context.Context, query string, tables filters.Tables, values []filters.Value, now time.Time, loc *time.Location, _ asker) (filters.Applied, error) {
	return filters.Apply(filters.Postgres, query, tables, values, now, loc)
}

func (postgresSQL) valuesQuery(src filters.Source, limit int) (string, time.Duration) {
	column := pgx.Identifier{src.Column}.Sanitize()
	return fmt.Sprintf("SELECT DISTINCT %s::text FROM %s WHERE %s IS NOT NULL ORDER BY 1 LIMIT %d",
		column, pgx.Identifier{src.Table.Schema, src.Table.Name}.Sanitize(), column, limit), 5 * time.Second
}

func (postgresSQL) checkCondition(_ context.Context, table filters.Table, condition string, run func(string) error) error {
	return run(conditionSQL(filters.Postgres, table, condition) + " LIMIT 0")
}

func (postgresSQL) countQuery(table filters.Table, _, condition string) string {
	return countSQL(filters.Postgres, table, condition)
}

func (postgresSQL) alsoNamed(filters.Table) []filters.Table { return nil }

func (postgresSQL) home() string   { return "" }
func (postgresSQL) hasSteps() bool { return false }

const sqlConditionHelp = "Write only a condition, as it goes after WHERE, such as status = 'active'."

func (postgresSQL) conditionHelp() string { return sqlConditionHelp }

func (postgresSQL) queryFormat() string { return "" }

// googleSQL is BigQuery's SQL. Its checks are BigQuery's dry runs, which are
// free and read nothing.
type googleSQL struct {
	cfg bigquery.Config
}

func (googleSQL) word() string { return "SQL" }

func (googleSQL) find(query string, tables filters.Tables) filters.Result {
	return filters.Find(filters.BigQuery, query, tables)
}

func (googleSQL) read(query string, tables filters.Tables) (filters.Reading, bool) {
	return filters.Read(filters.BigQuery, query, tables)
}

func (googleSQL) readCondition(table filters.Table, condition string, tables filters.Tables) (filters.Condition, error) {
	return filters.ReadCondition(filters.BigQuery, table, condition, tables)
}

func (g googleSQL) apply(ctx context.Context, query string, tables filters.Tables, values []filters.Value, now time.Time, loc *time.Location, _ asker) (filters.Applied, error) {
	applied, err := filters.Apply(filters.BigQuery, query, tables, values, now, loc)
	if err != nil || len(applied.Unsure) == 0 {
		return applied, err
	}
	if err := findTypes(ctx, g.cfg, query, &applied); err != nil {
		return filters.Applied{}, err
	}
	return applied, nil
}

// valuesQuery quotes names, which can't have backticks in them. A column can
// be a field of a record, such as device.category. Even a small query takes
// BigQuery a second or two.
func (googleSQL) valuesQuery(src filters.Source, limit int) (string, time.Duration) {
	quote := func(name string) string { return "`" + strings.NewReplacer("`", "", `\`, "").Replace(name) + "`" }
	column := quote(src.Column)
	if strings.Contains(src.Column, ".") {
		column = strings.ReplaceAll(column, ".", "`.`")
	}
	return fmt.Sprintf("SELECT DISTINCT CAST(%s AS STRING) FROM %s WHERE %s IS NOT NULL ORDER BY 1 LIMIT %d",
		column, quote(src.Table.Schema+"."+src.Table.Name), column, limit), 15 * time.Second
}

func (g googleSQL) checkCondition(ctx context.Context, table filters.Table, condition string, _ func(string) error) error {
	return g.cfg.Check(ctx, conditionSQL(filters.BigQuery, table, condition))
}

func (googleSQL) countQuery(table filters.Table, _, condition string) string {
	return countSQL(filters.BigQuery, table, condition)
}

func (googleSQL) home() string   { return "" }
func (googleSQL) hasSteps() bool { return false }

func (googleSQL) conditionHelp() string { return sqlConditionHelp }

func (googleSQL) queryFormat() string { return "" }

// alsoNamed has a table with its project, as in `project.dataset.table`.
func (g googleSQL) alsoNamed(table filters.Table) []filters.Table {
	return []filters.Table{{Schema: g.cfg.Project + "." + table.Schema, Name: table.Name}}
}

// clickHouseSQL is ClickHouse's SQL. Its checks are EXPLAIN, which reads nothing.
type clickHouseSQL struct {
	cfg clickhouse.Config
}

func (clickHouseSQL) word() string { return "SQL" }

func (clickHouseSQL) find(query string, tables filters.Tables) filters.Result {
	return filters.Find(filters.ClickHouse, query, tables)
}

func (clickHouseSQL) read(query string, tables filters.Tables) (filters.Reading, bool) {
	return filters.Read(filters.ClickHouse, query, tables)
}

func (clickHouseSQL) readCondition(table filters.Table, condition string, tables filters.Tables) (filters.Condition, error) {
	return filters.ReadCondition(filters.ClickHouse, table, condition, tables)
}

// apply asks ClickHouse about the columns whose type of time neither the
// schema nor the query gives away.
func (clickHouseSQL) apply(_ context.Context, query string, tables filters.Tables, values []filters.Value, now time.Time, loc *time.Location, ask asker) (filters.Applied, error) {
	applied, err := filters.Apply(filters.ClickHouse, query, tables, values, now, loc)
	if err != nil || len(applied.Unsure) == 0 {
		return applied, err
	}
	if err := askTypes(&applied, ask); err != nil {
		return filters.Applied{}, err
	}
	return applied, nil
}

func (clickHouseSQL) valuesQuery(src filters.Source, limit int) (string, time.Duration) {
	column, table := clickhouse.QuoteName(src.Column), filters.QuoteTable(filters.ClickHouse, src.Table)
	return fmt.Sprintf("SELECT DISTINCT toString(%s) FROM %s WHERE %s IS NOT NULL ORDER BY 1 LIMIT %d", column, table, column, limit), 5 * time.Second
}

func (clickHouseSQL) checkCondition(_ context.Context, table filters.Table, condition string, run func(string) error) error {
	return run("EXPLAIN " + conditionSQL(filters.ClickHouse, table, condition))
}

// countQuery counts each row once, also in a table that can have a row several times.
func (clickHouseSQL) countQuery(table filters.Table, engine, condition string) string {
	sql := countSQL(filters.ClickHouse, table, condition)
	if clickhouse.RepeatsRows(engine) {
		sql += " FINAL"
	}
	return sql
}

func (clickHouseSQL) alsoNamed(filters.Table) []filters.Table { return nil }

// home is the connection's database.
func (c clickHouseSQL) home() string { return c.cfg.Database }

func (clickHouseSQL) hasSteps() bool { return false }

func (clickHouseSQL) conditionHelp() string { return sqlConditionHelp }

func (clickHouseSQL) queryFormat() string { return "" }

// mongoPipeline is MongoDB's aggregation pipelines, written as JSON. A
// segment's condition is a $match document.
type mongoPipeline struct {
	// zone is the connection's time zone, which says whether a $dateTrunc of
	// now is a period people mean.
	zone string
}

func (mongoPipeline) word() string { return "query" }

func (m mongoPipeline) find(query string, tables filters.Tables) filters.Result {
	return filters.FindMongo(query, tables, m.zone)
}

func (mongoPipeline) read(query string, tables filters.Tables) (filters.Reading, bool) {
	return filters.ReadMongo(query, tables)
}

func (mongoPipeline) readCondition(table filters.Table, condition string, _ filters.Tables) (filters.Condition, error) {
	return filters.ReadMongoCondition(table, condition)
}

func (mongoPipeline) apply(_ context.Context, query string, tables filters.Tables, values []filters.Value, now time.Time, loc *time.Location, _ asker) (filters.Applied, error) {
	return filters.Apply(filters.Mongo, query, tables, values, now, loc)
}

// valuesQuery groups a collection by a field, which filters name only when
// its path is safe to write. Each name is written with json.Marshal.
func (mongoPipeline) valuesQuery(src filters.Source, limit int) (string, time.Duration) {
	quote := func(s string) string {
		b, _ := json.Marshal(s)
		return string(b)
	}
	return fmt.Sprintf(`{"collection": %s, "pipeline": [{"$match": {%s: {"$type": "string"}}}, {"$group": {"_id": %s}}, {"$sort": {"_id": 1}}, {"$limit": %d}, {"$project": {"_id": 0, "value": "$_id"}}]}`,
		quote(src.Table.Name), quote(src.Column), quote("$"+src.Column), limit), 5 * time.Second
}

// checkCondition runs the condition on one document at most, and gives back
// only a count of it.
func (mongoPipeline) checkCondition(_ context.Context, table filters.Table, condition string, run func(string) error) error {
	return run(filters.MongoConditionQuery(table, condition, `{"$limit": 1}`, `{"$count": "n"}`))
}

func (mongoPipeline) countQuery(table filters.Table, _, condition string) string {
	return filters.MongoCountQuery(table, condition)
}

func (mongoPipeline) conditionHelp() string {
	return `Write only a condition, as it goes in $match, such as {"status": "active"}.`
}

func (mongoPipeline) alsoNamed(filters.Table) []filters.Table { return nil }

func (mongoPipeline) home() string   { return "" }
func (mongoPipeline) hasSteps() bool { return true }

// queryFormat is all an AI app needs to write a pipeline Glint reads well. It's
// given only with a MongoDB connection, so other apps never read it.
func (mongoPipeline) queryFormat() string {
	return `A JSON object with the collection and an aggregation pipeline, such as {"collection": "orders", "pipeline": [{"$match": {"placed_at": {"$gte": {"$date": "2026-01-01T00:00:00Z"}}}}, {"$group": {"_id": {"$dateTrunc": {"date": "$placed_at", "unit": "month"}}, "total": {"$sum": "$total"}}}, {"$sort": {"_id": 1}}]}. Glint runs only stages that read. Filters are found in $match, and time grains in $dateTrunc. A segment's condition is a $match document. Fields of objects, such as _id's, become columns named by their path. Write such a query wherever Glint's instructions say SQL.`
}

// filterType is a column's type, as filters read it. MongoDB's fields inside
// arrays are arrays to filters, since a condition on one matches any element.
func (c Connection) filterType(col source.Column) string {
	if _, ok := c.Source.(mongodb.Config); ok && col.Comment == mongodb.InArray {
		return "array"
	}
	return col.Type
}

// conditionSQL selects nothing from a table, where a condition holds.
func conditionSQL(dialect filters.Dialect, table filters.Table, condition string) string {
	return "SELECT 1 FROM " + filters.QuoteTable(dialect, table) + " WHERE " + filters.ConditionSQL(condition)
}

func countSQL(dialect filters.Dialect, table filters.Table, condition string) string {
	return "SELECT count(CASE WHEN " + filters.ConditionSQL(condition) + " THEN 1 END), count(*) FROM " + filters.QuoteTable(dialect, table)
}
