package connections

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/source"
)

// SaveSchema applies a synced schema in one transaction and marks the sync as
// succeeded. It does nothing if the sync is no longer running, because the
// connection was edited or deleted in the meantime.
func (s *Store) SaveSchema(ctx context.Context, id string, schema *source.Schema) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE connections SET sync_state = 'succeeded', sync_error = '', synced_at = now()
			WHERE id = $1 AND sync_state = 'running'`, id)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		tableIDs, err := saveTables(ctx, tx, id, schema.Tables)
		if err != nil {
			return fmt.Errorf("save tables: %w", err)
		}
		if err := saveColumns(ctx, tx, id, schema.Tables, tableIDs); err != nil {
			return fmt.Errorf("save columns: %w", err)
		}
		if err := saveForeignKeys(ctx, tx, id, schema.ForeignKeys, tableIDs); err != nil {
			return fmt.Errorf("save foreign keys: %w", err)
		}
		return nil
	})
}

func saveTables(ctx context.Context, tx pgx.Tx, connectionID string, tables []source.Table) (map[source.TableName]string, error) {
	var schemas, names, kinds, comments, engines []string
	for _, t := range tables {
		schemas = append(schemas, t.Schema)
		names = append(names, t.Name)
		kinds = append(kinds, t.Kind)
		comments = append(comments, t.Comment)
		engines = append(engines, t.Engine)
	}
	rows, err := tx.Query(ctx, `
		INSERT INTO source_tables (connection_id, schema_name, name, kind, comment, engine)
		SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
		ON CONFLICT (connection_id, schema_name, name) DO UPDATE
		SET kind = excluded.kind, comment = excluded.comment, engine = excluded.engine, removed_at = NULL
		RETURNING schema_name, name, id`,
		connectionID, schemas, names, kinds, comments, engines)
	if err != nil {
		return nil, err
	}
	ids := make(map[source.TableName]string, len(tables))
	kept := make([]string, 0, len(tables))
	var (
		name source.TableName
		id   string
	)
	_, err = pgx.ForEachRow(rows, []any{&name.Schema, &name.Name, &id}, func() error {
		ids[name] = id
		kept = append(kept, id)
		return nil
	})
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx, `
		UPDATE source_tables SET removed_at = now()
		WHERE connection_id = $1 AND removed_at IS NULL AND id <> ALL ($2::uuid[])`, connectionID, kept)
	return ids, err
}

func saveColumns(ctx context.Context, tx pgx.Tx, connectionID string, tables []source.Table, tableIDs map[source.TableName]string) error {
	var (
		tableID, names, types, comments []string
		nullable                        []bool
		positions                       []int32
		keyPositions                    []*int32
		seen                            []*float64
	)
	for _, t := range tables {
		for _, c := range t.Columns {
			tableID = append(tableID, tableIDs[t.TableName])
			names = append(names, c.Name)
			types = append(types, c.Type)
			nullable = append(nullable, c.Nullable)
			positions = append(positions, c.Position)
			keyPositions = append(keyPositions, c.PrimaryKeyPosition)
			comments = append(comments, c.Comment)
			seen = append(seen, c.Seen)
		}
	}
	// Marking everything as removed first leaves only the missing ones marked.
	// Columns that were already removed keep their original time.
	_, err := tx.Exec(ctx, `
		UPDATE source_columns SET removed_at = now()
		FROM source_tables
		WHERE source_tables.id = source_columns.table_id
		AND source_tables.connection_id = $1 AND source_columns.removed_at IS NULL`, connectionID)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO source_columns (table_id, name, data_type, nullable, position, primary_key_position, comment, seen)
		SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::boolean[], $5::integer[], $6::integer[], $7::text[], $8::real[])
		ON CONFLICT (table_id, name) DO UPDATE
		SET data_type = excluded.data_type, nullable = excluded.nullable, position = excluded.position,
			primary_key_position = excluded.primary_key_position, comment = excluded.comment, seen = excluded.seen,
			removed_at = NULL`,
		tableID, names, types, nullable, positions, keyPositions, comments, seen)
	return err
}

func saveForeignKeys(ctx context.Context, tx pgx.Tx, connectionID string, keys []source.ForeignKey, tableIDs map[source.TableName]string) error {
	_, err := tx.Exec(ctx, `
		DELETE FROM source_foreign_keys
		USING source_tables
		WHERE source_tables.id = source_foreign_keys.table_id AND source_tables.connection_id = $1`, connectionID)
	if err != nil {
		return err
	}
	batch := &pgx.Batch{}
	for _, fk := range keys {
		batch.Queue(`
			INSERT INTO source_foreign_keys (table_id, name, columns, target_table_id, target_columns)
			VALUES ($1, $2, $3, $4, $5)`,
			tableIDs[fk.Table], fk.Name, fk.Columns, tableIDs[fk.Target], fk.TargetColumns)
	}
	return tx.SendBatch(ctx, batch).Close()
}

// StoredTable is a table from the last successful sync.
type StoredTable struct {
	ID string
	source.Table
	ForeignKeys []source.ForeignKey
}

// engine is a ClickHouse table's, and empty for others and for unknown tables.
func (s *Store) engine(ctx context.Context, connectionID string, t filters.Table) (engine string, err error) {
	err = s.pool.QueryRow(ctx, `
		SELECT coalesce(max(engine), '') FROM source_tables
		WHERE connection_id = $1 AND schema_name = $2 AND name = $3 AND removed_at IS NULL`, connectionID, t.Schema, t.Name).Scan(&engine)
	return engine, err
}

// Schema returns the last synced schema, without anything that was removed.
func (s *Store) Schema(ctx context.Context, connectionID string) ([]StoredTable, error) {
	var tables []StoredTable
	// One snapshot, in case a sync finishes between these queries.
	options := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	err := pgx.BeginTxFunc(ctx, s.pool, options, func(tx pgx.Tx) error {
		index := map[string]int{}
		rows, err := tx.Query(ctx, `
			SELECT id, schema_name, name, kind, comment, engine FROM source_tables
			WHERE connection_id = $1 AND removed_at IS NULL
			ORDER BY schema_name, name`, connectionID)
		if err != nil {
			return err
		}
		var t StoredTable
		_, err = pgx.ForEachRow(rows, []any{&t.ID, &t.Schema, &t.Name, &t.Kind, &t.Comment, &t.Engine}, func() error {
			index[t.ID] = len(tables)
			tables = append(tables, t)
			return nil
		})
		if err != nil {
			return err
		}

		rows, err = tx.Query(ctx, `
			SELECT c.table_id, c.name, c.data_type, c.nullable, c.position, c.primary_key_position, c.comment, c.seen
			FROM source_columns c
			JOIN source_tables t ON t.id = c.table_id
			WHERE t.connection_id = $1 AND t.removed_at IS NULL AND c.removed_at IS NULL
			ORDER BY c.table_id, c.position`, connectionID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var (
				tableID string
				c       source.Column
			)
			if err := rows.Scan(&tableID, &c.Name, &c.Type, &c.Nullable, &c.Position, &c.PrimaryKeyPosition, &c.Comment, &c.Seen); err != nil {
				return err
			}
			table := &tables[index[tableID]]
			table.Columns = append(table.Columns, c)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		rows, err = tx.Query(ctx, `
			SELECT fk.table_id, fk.name, fk.columns, target.schema_name, target.name, fk.target_columns
			FROM source_foreign_keys fk
			JOIN source_tables t ON t.id = fk.table_id
			JOIN source_tables target ON target.id = fk.target_table_id
			WHERE t.connection_id = $1 AND t.removed_at IS NULL
			ORDER BY fk.table_id, fk.name`, connectionID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var (
				tableID string
				fk      source.ForeignKey
			)
			if err := rows.Scan(&tableID, &fk.Name, &fk.Columns, &fk.Target.Schema, &fk.Target.Name, &fk.TargetColumns); err != nil {
				return err
			}
			table := &tables[index[tableID]]
			table.ForeignKeys = append(table.ForeignKeys, fk)
		}
		return rows.Err()
	})
	return tables, err
}
