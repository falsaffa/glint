package clickhouse

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/falsaffa/glint/backend/internal/source"
)

// visible is which tables Glint shows, in system.tables. ClickHouse already
// leaves out those the user can't read. A materialized view without a table of
// its own keeps its rows in one whose name starts with .inner, and a temporary
// table is in no database.
const visible = `database NOT IN ('', 'system', 'information_schema', 'INFORMATION_SCHEMA') AND NOT startsWith(name, '.inner')`

// ReadSchema reads what ClickHouse says about its tables. It never reads their rows.
func (cfg Config) ReadSchema(ctx context.Context) (*source.Schema, error) {
	tables, err := cfg.ask(ctx, "SELECT database, name, engine, comment FROM system.tables WHERE "+visible+" ORDER BY database, name")
	if err != nil {
		return nil, cfg.explain(ctx, fmt.Errorf("read tables: %w", err))
	}
	schema := &source.Schema{}
	index := map[source.TableName]int{}
	for _, row := range tables {
		if len(row) != 4 {
			return nil, errors.New("read tables: a row isn't as expected")
		}
		t := source.Table{TableName: source.TableName{Schema: row[0], Name: row[1]}, Kind: kindOf(row[2]), Engine: row[2], Comment: row[3]}
		index[t.TableName] = len(schema.Tables)
		schema.Tables = append(schema.Tables, t)
	}

	// An EPHEMERAL column only takes part in inserts, and can't be read.
	columns, err := cfg.ask(ctx, `
		SELECT database, table, name, type, position, is_in_primary_key, comment
		FROM system.columns
		WHERE database NOT IN ('', 'system', 'information_schema', 'INFORMATION_SCHEMA')
			AND NOT startsWith(table, '.inner') AND default_kind != 'EPHEMERAL'
		ORDER BY database, table, position`)
	if err != nil {
		return nil, cfg.explain(ctx, fmt.Errorf("read columns: %w", err))
	}
	keys := map[int]int32{}
	for _, row := range columns {
		if len(row) != 7 {
			return nil, errors.New("read columns: a row isn't as expected")
		}
		// A table made since the first question waits for the next sync.
		at, ok := index[source.TableName{Schema: row[0], Name: row[1]}]
		if !ok {
			continue
		}
		position, err := strconv.ParseInt(row[4], 10, 32)
		if err != nil {
			return nil, fmt.Errorf("read columns: %w", err)
		}
		c := source.Column{Name: row[2], Type: row[3], Position: int32(position), Comment: row[6],
			Nullable: strings.HasPrefix(row[3], "Nullable(") || strings.HasPrefix(row[3], "LowCardinality(Nullable(")}
		if row[5] == "1" {
			keys[at]++
			key := keys[at]
			c.PrimaryKeyPosition = &key
		}
		schema.Tables[at].Columns = append(schema.Tables[at].Columns, c)
	}
	return schema, nil
}

// elsewhere are the engines whose rows are in another system, by how their
// names start.
var elsewhere = []string{
	"ArrowFlight", "Azure", "DeltaLake", "Executable", "ExternalDistributed", "File", "GCS", "HDFS", "Hive", "Hudi", "Iceberg",
	"JDBC", "Kafka", "MongoDB", "MySQL", "NATS", "ODBC", "Paimon", "PostgreSQL", "RabbitMQ", "Redis", "S3", "SQLite", "URL", "YTsaurus",
}

func kindOf(engine string) string {
	switch engine {
	case "View":
		return "view"
	case "MaterializedView", "WindowView", "LiveView":
		return "materialized_view"
	}
	for _, name := range elsewhere {
		if strings.HasPrefix(engine, name) {
			return "foreign_table"
		}
	}
	return "table"
}

// RepeatsRows reports whether a table with this engine can have a row more than
// once until ClickHouse merges its parts, so that reading each once takes FINAL.
func RepeatsRows(engine string) bool {
	if !strings.HasSuffix(engine, "MergeTree") {
		return false
	}
	for _, word := range []string{"Replacing", "Collapsing", "Summing", "Aggregating", "Coalescing"} {
		if strings.Contains(engine, word) {
			return true
		}
	}
	return false
}
