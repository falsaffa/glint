package connections

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/filters"
	"github.com/falsaffa/glint/backend/internal/source"
	"github.com/falsaffa/glint/backend/internal/source/bigquery"
	"github.com/falsaffa/glint/backend/internal/source/clickhouse"
)

// Context is what the organization's words mean, which AI apps get along with
// connections and schemas, and everyone with a query's result. contexts.Service
// is one. Each answer has only what the user may see.
type Context interface {
	// Overview is what to know before querying anything.
	Overview(ctx context.Context) (*glintv1.ContextOverview, error)
	// ForTables is what's kept about some tables of a connection.
	ForTables(ctx context.Context, connectionID string, tables []filters.Table) ([]*glintv1.ContextForTable, error)
	// ForSQL is what's kept about the tables that SQL reads, and which segments'
	// conditions it doesn't have.
	ForSQL(ctx context.Context, connectionID, sql string) ([]*glintv1.ContextForTable, error)
}

// ContextForSQL is what comes with a query's result. The query has already run,
// so a problem here is only logged.
func ContextForSQL(ctx context.Context, c Context, connectionID, sql string) []*glintv1.ContextForTable {
	if c == nil {
		return nil
	}
	out, err := c.ForSQL(ctx, connectionID, sql)
	if err != nil {
		slog.Error("couldn't read the context for a query", "connection", connectionID, "error", err)
	}
	return out
}

// Reader reads SQL with a connection's synced schema.
type Reader struct {
	Dialect filters.Dialect
	Tables  filters.Tables
	name    string
}

// Reader is for the SQL of a connection, whoever asks.
func (s *Service) Reader(ctx context.Context, connectionID string) (Reader, error) {
	conn, err := s.get(ctx, connectionID)
	if err != nil {
		return Reader{}, err
	}
	tables, err := s.tables(ctx, conn)
	return Reader{Dialect: conn.dialect(), Tables: tables, name: conn.Name}, err
}

// Table finds a table by its name, such as "public.orders", or "orders" if only
// one schema has it. Its error is written for the user.
func (r Reader) Table(name string) (filters.Table, error) {
	name = strings.TrimSpace(name)
	var found []filters.Table
	for t := range r.Tables {
		// ClickHouse's own database is there without a table.
		if t.Name == "" {
			continue
		}
		// BigQuery's are there a second time, with their project.
		if r.Dialect == filters.BigQuery && strings.Contains(t.Schema, ".") {
			continue
		}
		if t.Schema+"."+t.Name == name {
			return t, nil
		}
		if t.Name == name {
			found = append(found, t)
		}
	}
	switch len(found) {
	case 0:
		return filters.Table{}, invalid(fmt.Sprintf("There's no table named “%s” in %s. If it's new, sync the schema in Settings first.", name, r.name))
	case 1:
		return found[0], nil
	}
	return filters.Table{}, invalid(fmt.Sprintf("%s has several tables named “%s”. Write it with its schema, such as %s.%s.", r.name, name, found[0].Schema, name))
}

// CheckCondition refuses a condition that isn't one, or that the database
// can't run. It reads no rows, so it isn't in the audit log.
func (s *Service) CheckCondition(ctx context.Context, connectionID string, table filters.Table, condition string) error {
	conn, err := s.get(ctx, connectionID)
	if err != nil {
		return fail("check condition", err)
	}
	if err := s.isCondition(ctx, conn, table, condition); err != nil {
		return err
	}
	sql := "SELECT 1 FROM " + filters.QuoteTable(conn.dialect(), table) + " WHERE " + filters.ConditionSQL(condition)
	switch cfg := conn.Source.(type) {
	case bigquery.Config:
		err = cfg.Check(ctx, sql)
	case clickhouse.Config:
		_, _, err = s.Store.query(ctx, conn, "EXPLAIN "+sql, nil, s.Limits)
	default:
		_, _, err = s.Store.query(ctx, conn, sql+" LIMIT 0", nil, s.Limits)
	}
	return conditionError(conn, err)
}

// CountRows counts a table's rows, and those that a condition matches. It counts
// each once, also in a ClickHouse table that can have a row several times.
func (s *Service) CountRows(ctx context.Context, connectionID string, table filters.Table, condition string) (matching, total int64, err error) {
	conn, err := s.get(ctx, connectionID)
	if err != nil {
		return 0, 0, fail("count rows", err)
	}
	if err := s.isCondition(ctx, conn, table, condition); err != nil {
		return 0, 0, err
	}
	sql := "SELECT count(CASE WHEN " + filters.ConditionSQL(condition) + " THEN 1 END), count(*) FROM " + filters.QuoteTable(conn.dialect(), table)
	if engine, err := s.Store.engine(ctx, conn.ID, table); err != nil {
		return 0, 0, fail("count rows", err)
	} else if clickhouse.RepeatsRows(engine) {
		sql += " FINAL"
	}
	running := s.startQuery(ctx, conn, audit.Query{Action: glintv1.AuditAction_AUDIT_ACTION_QUERY_RUN, SQL: sql})
	result, waited, err := s.Store.query(ctx, conn, sql, nil, s.Limits)
	running.Waited(waited)
	endQuery(ctx, running, result.Count(), err)
	if err != nil {
		return 0, 0, conditionError(conn, err)
	}
	if len(result.Rows) != 1 || len(result.Rows[0]) != 2 || result.Rows[0][0] == nil || result.Rows[0][1] == nil {
		return 0, 0, fail("count rows", errors.New("counting gave no counts"))
	}
	matching, err = strconv.ParseInt(*result.Rows[0][0], 10, 64)
	if err == nil {
		total, err = strconv.ParseInt(*result.Rows[0][1], 10, 64)
	}
	if err != nil {
		return 0, 0, fail("count rows", err)
	}
	return matching, total, nil
}

// isCondition refuses text that's more than a condition, before it goes into SQL.
func (s *Service) isCondition(ctx context.Context, conn Connection, table filters.Table, condition string) error {
	tables, err := s.tables(ctx, conn)
	if err != nil {
		return fail("read condition", err)
	}
	_, err = filters.ReadCondition(conn.dialect(), table, condition, tables)
	if errors.Is(err, filters.ErrNotCondition) {
		return invalid("Write only a condition, as it goes after WHERE, such as status = 'active'.")
	}
	if err != nil {
		return invalid("Glint couldn't read the condition: " + strings.TrimSuffix(err.Error(), ".") + ".")
	}
	return nil
}

func conditionError(conn Connection, err error) error {
	var queryErr *source.QueryError
	if errors.As(err, &queryErr) {
		message := queryErr.Message
		if queryErr.Hint != "" {
			message += " " + queryErr.Hint
		}
		return tell(connect.CodeInvalidArgument, fmt.Sprintf("The condition doesn't run in %s: %s", conn.Name, message))
	}
	if err != nil {
		return fail("run condition", err)
	}
	return nil
}
