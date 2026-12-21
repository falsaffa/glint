package source

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgproto3"
	"github.com/jackc/pgx/v5/pgtype"
)

// Limits stop one query from overloading Glint or the customer's database.
type Limits struct {
	Duration time.Duration
	Rows     int
	Bytes    int
}

type Result struct {
	Columns []ResultColumn
	Rows    [][]*string
	// Truncated means a limit was reached and rows were left out.
	Truncated bool
	Duration  time.Duration
}

type ResultColumn struct {
	Name string
	Type string
}

// QueryError is a query that the database didn't complete. It is written for
// the user and can quote their data, so it must not be logged.
type QueryError struct {
	Message  string
	Detail   string
	Hint     string
	Position int32
	// Code is Postgres's SQLSTATE, when Postgres gave the error.
	Code string
}

func (e *QueryError) Error() string { return e.Message }

// Params supplies a statement's parameters, as text, once Postgres has said
// what type each one is. A nil Params means the statement has none.
type Params func(types []uint32) ([]string, error)

// Query runs one read-only statement. Cancelling ctx cancels it on the server.
// An error from params is returned as it is.
func Query(ctx context.Context, cfg Config, sql string, params Params, limits Limits) (*Result, error) {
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
	if params != nil {
		desc, err := pg.Prepare(ctx, "", sql, nil)
		if err != nil {
			return nil, queryError(ctx, err, limits)
		}
		texts, err := params(desc.ParamOIDs)
		if err != nil {
			return nil, err
		}
		types = desc.ParamOIDs
		for _, text := range texts {
			values = append(values, []byte(text))
		}
	}
	start := time.Now()
	reader := pg.ExecParams(ctx, sql, values, types, nil, nil)
	result := &Result{}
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
		result.Columns = append(result.Columns, ResultColumn{Name: field.Name, Type: typeName(conn.TypeMap(), field.DataTypeOID)})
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

func queryError(ctx context.Context, err error, limits Limits) error {
	timedOut := &QueryError{Message: fmt.Sprintf("The query was cancelled because it ran for longer than %s.", limits.Duration)}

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
			return &QueryError{Message: "Glint only runs read-only queries: " + pgErr.Message}
		case "42601":
			if pgErr.Message == "cannot insert multiple commands into a prepared statement" {
				return &QueryError{Message: "Run one statement at a time."}
			}
		}
		return &QueryError{Message: pgErr.Message, Detail: pgErr.Detail, Hint: pgErr.Hint, Position: pgErr.Position, Code: pgErr.Code}
	}
	var tooLong *pgproto3.ExceededMaxBodyLenErr
	if errors.As(err, &tooLong) {
		return &QueryError{Message: "A single row is larger than the result size limit. Select fewer or smaller columns."}
	}
	return &QueryError{Message: "The connection to the database was lost while the query was running."}
}

func typeName(types *pgtype.Map, oid uint32) string {
	if t, ok := types.TypeForOID(oid); ok {
		return t.Name
	}
	return ""
}
