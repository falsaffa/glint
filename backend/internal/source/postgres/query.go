package postgres

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgproto3"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/falsaffa/glint/backend/internal/source"
)

// Query runs one read-only statement. Cancelling ctx cancels it on the server.
// An error from a parameter's Format is returned as it is.
func (cfg Config) Query(ctx context.Context, sql string, params []source.Param, limits source.Limits) (*source.Result, error) {
	conn, err := connect(ctx, cfg, limits.Bytes)
	if err != nil {
		return nil, err
	}
	defer closeConn(conn)

	// The server enforces the time limit. This is a fallback in case it doesn't.
	ctx, cancel := context.WithTimeout(ctx, limits.Duration+cancelGracePeriod)
	defer cancel()

	pg := conn.PgConn()
	begin := fmt.Sprintf("BEGIN READ ONLY; SET LOCAL statement_timeout = %d", limits.Duration.Milliseconds())
	if _, err := pg.Exec(ctx, begin).ReadAll(); err != nil {
		return nil, queryError(ctx, err, limits)
	}

	// Prepare and ExecParams use the extended protocol, which accepts only one
	// statement. That is what stops a query from ending the read-only
	// transaction and then writing. Never use Exec for a user's SQL.
	var (
		values [][]byte
		types  []uint32
	)
	if len(params) > 0 {
		desc, err := pg.Prepare(ctx, "", sql, nil)
		if err != nil {
			return nil, queryError(ctx, err, limits)
		}
		if len(desc.ParamOIDs) != len(params) {
			return nil, fmt.Errorf("the query has %d parameters, and was given %d", len(desc.ParamOIDs), len(params))
		}
		types = desc.ParamOIDs
		for i, oid := range types {
			value, err := params[i].Format(paramType(oid))
			if err != nil {
				return nil, err
			}
			values = append(values, []byte(paramText(value)))
		}
	}
	start := time.Now()
	reader := pg.ExecParams(ctx, sql, values, types, nil, nil)
	result := &source.Result{}
	size := 0
	for reader.NextRow() {
		if len(result.Rows) == limits.Rows {
			result.Truncated = true
			break
		}
		fields := reader.FieldDescriptions()
		row := make([]*string, len(fields))
		for i, value := range reader.Values() {
			if value == nil {
				continue
			}
			text := string(value)
			if fields[i].DataTypeOID == pgtype.BoolOID {
				text = strconv.FormatBool(text == "t")
			}
			row[i] = &text
			size += len(text)
		}
		if size > limits.Bytes {
			result.Truncated = true
			break
		}
		result.Rows = append(result.Rows, row)
	}
	for _, field := range reader.FieldDescriptions() {
		result.Columns = append(result.Columns, source.ResultColumn{Name: field.Name, Type: typeName(conn.TypeMap(), field.DataTypeOID)})
	}
	if result.Truncated {
		// Tell the server to stop. Otherwise closing would read the remaining rows.
		cancel()
		reader.Close()
	} else if _, err := reader.Close(); err != nil {
		return nil, queryError(ctx, err, limits)
	}
	result.Duration = time.Since(start)
	return result, nil
}

func queryError(ctx context.Context, err error, limits source.Limits) error {
	timedOut := &source.QueryError{Message: fmt.Sprintf("The query was cancelled because it ran for longer than %s.", limits.Duration)}

	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return timedOut
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch pgErr.Code {
		case "57014":
			if pgErr.Message == "canceling statement due to statement timeout" {
				return timedOut
			}
		case "25006":
			return &source.QueryError{Message: "Glint only runs read-only queries: " + pgErr.Message}
		case "42601":
			if pgErr.Message == "cannot insert multiple commands into a prepared statement" {
				return &source.QueryError{Message: "Run one statement at a time."}
			}
		}
		return &source.QueryError{Message: pgErr.Message, Detail: pgErr.Detail, Hint: pgErr.Hint, Position: pgErr.Position, Code: pgErr.Code}
	}
	var tooLong *pgproto3.ExceededMaxBodyLenErr
	if errors.As(err, &tooLong) {
		return &source.QueryError{Message: "A single row is larger than the result size limit. Select fewer or smaller columns."}
	}
	return &source.QueryError{Message: "The connection to the database was lost while the query was running."}
}

func typeName(types *pgtype.Map, oid uint32) string {
	if t, ok := types.TypeForOID(oid); ok {
		return t.Name
	}
	return ""
}

// paramTypes are the types of parameters that Glint checks values for itself,
// or writes in their own way. An array has the type of its elements. Postgres
// checks the rest, such as enums.
var paramTypes = map[uint32]source.Type{
	pgtype.DateOID: source.Date, pgtype.TimestampOID: source.Clock, pgtype.TimestamptzOID: source.Moment,
	pgtype.Int2OID: source.Int16, pgtype.Int4OID: source.Int32, pgtype.Int8OID: source.Int64,
	pgtype.NumericOID: source.Decimal, pgtype.Float4OID: source.Decimal, pgtype.Float8OID: source.Decimal,
	pgtype.BoolOID: source.Bool, pgtype.UUIDOID: source.UUID,
	pgtype.TextOID: source.Text, pgtype.VarcharOID: source.Text, pgtype.BPCharOID: source.Text,

	pgtype.Int2ArrayOID: source.Int16, pgtype.Int4ArrayOID: source.Int32, pgtype.Int8ArrayOID: source.Int64,
	pgtype.NumericArrayOID: source.Decimal, pgtype.Float4ArrayOID: source.Decimal, pgtype.Float8ArrayOID: source.Decimal,
	pgtype.UUIDArrayOID: source.UUID,
	pgtype.TextArrayOID: source.Text, pgtype.VarcharArrayOID: source.Text, pgtype.BPCharArrayOID: source.Text,
}

func paramType(oid uint32) source.Type { return paramTypes[oid] }

// paramText writes a value as Postgres reads it. In a list, each value is
// quoted, so a comma or brace in one stays part of it.
func paramText(v source.Value) string {
	if v.List == nil {
		return v.Text
	}
	quoted := make([]string, len(v.List))
	for i, text := range v.List {
		quoted[i] = `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(text) + `"`
	}
	return "{" + strings.Join(quoted, ",") + "}"
}
