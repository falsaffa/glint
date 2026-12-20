package source

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// Schema describes the tables that the connection's user can read.
type Schema struct {
	Tables      []Table
	ForeignKeys []ForeignKey
}

type TableName struct {
	Schema string
	Name   string
}

type Table struct {
	TableName
	// Kind is table, view, materialized_view, or foreign_table.
	Kind    string
	Comment string
	Columns []Column
}

type Column struct {
	Name     string
	Type     string
	Nullable bool
	Position int32
	// PrimaryKeyPosition is nil for columns outside the primary key.
	PrimaryKeyPosition *int32
	Comment            string
}

type ForeignKey struct {
	Name          string
	Table         TableName
	Columns       []string
	Target        TableName
	TargetColumns []string
}

// visible selects what to sync. It leaves out system schemas, individual
// partitions (their parent table covers them), and anything the user can't read.
const visible = `
	WITH visible AS (
		SELECT c.oid, n.nspname, c.relname, c.relkind
		FROM pg_catalog.pg_class c
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
		AND NOT c.relispartition
		AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
		AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
		AND pg_catalog.has_any_column_privilege(c.oid, 'SELECT')
	)`

// ReadSchema reads the system catalogs. It never reads table rows.
func ReadSchema(ctx context.Context, cfg Config) (*Schema, error) {
	conn, err := connect(ctx, cfg, 0)
	if err != nil {
		return nil, err
	}
	defer closeConn(conn)

	schema := &Schema{}
	// One snapshot keeps the three queries consistent with each other.
	options := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	err = pgx.BeginTxFunc(ctx, conn, options, func(tx pgx.Tx) error {
		if err := schema.readTables(ctx, tx); err != nil {
			return fmt.Errorf("read tables: %w", err)
		}
		if err := schema.readForeignKeys(ctx, tx); err != nil {
			return fmt.Errorf("read foreign keys: %w", err)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return schema, nil
}

func (s *Schema) readTables(ctx context.Context, tx pgx.Tx) error {
	rows, err := tx.Query(ctx, visible+`
		SELECT oid, nspname, relname,
			CASE relkind
				WHEN 'v' THEN 'view'
				WHEN 'm' THEN 'materialized_view'
				WHEN 'f' THEN 'foreign_table'
				ELSE 'table'
			END,
			coalesce(pg_catalog.obj_description(oid, 'pg_class'), '')
		FROM visible
		ORDER BY nspname, relname`)
	if err != nil {
		return err
	}
	index := map[uint32]int{}
	var (
		oid uint32
		t   Table
	)
	_, err = pgx.ForEachRow(rows, []any{&oid, &t.Schema, &t.Name, &t.Kind, &t.Comment}, func() error {
		index[oid] = len(s.Tables)
		s.Tables = append(s.Tables, t)
		return nil
	})
	if err != nil {
		return err
	}

	rows, err = tx.Query(ctx, visible+`
		SELECT a.attrelid, a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod), NOT a.attnotnull,
			a.attnum::int, array_position(pk.conkey, a.attnum),
			coalesce(pg_catalog.col_description(a.attrelid, a.attnum), '')
		FROM visible v
		JOIN pg_catalog.pg_attribute a ON a.attrelid = v.oid
		LEFT JOIN pg_catalog.pg_constraint pk ON pk.conrelid = v.oid AND pk.contype = 'p'
		WHERE a.attnum > 0 AND NOT a.attisdropped
		ORDER BY a.attrelid, a.attnum`)
	if err != nil {
		return err
	}
	var c Column
	_, err = pgx.ForEachRow(rows, []any{&oid, &c.Name, &c.Type, &c.Nullable, &c.Position, &c.PrimaryKeyPosition, &c.Comment}, func() error {
		table := &s.Tables[index[oid]]
		column := c
		if c.PrimaryKeyPosition != nil {
			position := *c.PrimaryKeyPosition
			column.PrimaryKeyPosition = &position
		}
		table.Columns = append(table.Columns, column)
		return nil
	})
	return err
}

func (s *Schema) readForeignKeys(ctx context.Context, tx pgx.Tx) error {
	rows, err := tx.Query(ctx, visible+`
		SELECT fk.conname, v.nspname, v.relname,
			ARRAY(
				SELECT a.attname::text
				FROM unnest(fk.conkey) WITH ORDINALITY AS k (attnum, n)
				JOIN pg_catalog.pg_attribute a ON a.attrelid = fk.conrelid AND a.attnum = k.attnum
				ORDER BY k.n
			),
			target.nspname, target.relname,
			ARRAY(
				SELECT a.attname::text
				FROM unnest(fk.confkey) WITH ORDINALITY AS k (attnum, n)
				JOIN pg_catalog.pg_attribute a ON a.attrelid = fk.confrelid AND a.attnum = k.attnum
				ORDER BY k.n
			)
		FROM pg_catalog.pg_constraint fk
		JOIN visible v ON v.oid = fk.conrelid
		JOIN visible target ON target.oid = fk.confrelid
		WHERE fk.contype = 'f' AND fk.conparentid = 0
		ORDER BY v.nspname, v.relname, fk.conname`)
	if err != nil {
		return err
	}
	s.ForeignKeys, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (ForeignKey, error) {
		var fk ForeignKey
		err := row.Scan(&fk.Name, &fk.Table.Schema, &fk.Table.Name, &fk.Columns, &fk.Target.Schema, &fk.Target.Name, &fk.TargetColumns)
		return fk, err
	})
	return err
}
