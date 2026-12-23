package postgres

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/source"
)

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
func (cfg Config) ReadSchema(ctx context.Context) (*source.Schema, error) {
	conn, err := connect(ctx, cfg, 0)
	if err != nil {
		return nil, err
	}
	defer closeConn(conn)

	schema := &source.Schema{}
	// One snapshot keeps the three queries consistent with each other.
	options := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	err = pgx.BeginTxFunc(ctx, conn, options, func(tx pgx.Tx) error {
		if err := readTables(ctx, tx, schema); err != nil {
			return fmt.Errorf("read tables: %w", err)
		}
		if err := readForeignKeys(ctx, tx, schema); err != nil {
			return fmt.Errorf("read foreign keys: %w", err)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return schema, nil
}

func readTables(ctx context.Context, tx pgx.Tx, s *source.Schema) error {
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
		t   source.Table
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
	var c source.Column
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

// onlyOwn leaves out the copies of a partitioned table's foreign keys that
// Postgres 11 and newer make for each partition. Postgres 10 has neither them
// nor the column that tells them apart.
func onlyOwn(tx pgx.Tx) string {
	// Such as "10.23" or "16.4 (Debian 16.4-1)".
	major, _, _ := strings.Cut(tx.Conn().PgConn().ParameterStatus("server_version"), ".")
	if n, err := strconv.Atoi(major); err == nil && n < 11 {
		return ""
	}
	return " AND fk.conparentid = 0"
}

func readForeignKeys(ctx context.Context, tx pgx.Tx, s *source.Schema) error {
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
		WHERE fk.contype = 'f'`+onlyOwn(tx)+`
		ORDER BY v.nspname, v.relname, fk.conname`)
	if err != nil {
		return err
	}
	s.ForeignKeys, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (source.ForeignKey, error) {
		var fk source.ForeignKey
		err := row.Scan(&fk.Name, &fk.Table.Schema, &fk.Table.Name, &fk.Columns, &fk.Target.Schema, &fk.Target.Name, &fk.TargetColumns)
		return fk, err
	})
	return err
}
