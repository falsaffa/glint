package clickhouse

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/falsaffa/glint/backend/internal/clickhousesql"
	"github.com/falsaffa/glint/backend/internal/source"
)

// answerGrace is how much later than ClickHouse Glint gives up, so that it's
// ClickHouse that says when a query ran for too long.
const answerGrace = time.Second

var (
	errReadOnly  = &source.QueryError{Message: "Glint only runs read-only queries, which start with SELECT, WITH, FROM, SHOW, DESCRIBE, EXISTS, or EXPLAIN."}
	errElsewhere = &source.QueryError{Message: "Glint only runs queries that read this database. ClickHouse refused this one, because it writes, or reads from another server or a file."}
	errDescribe  = &source.QueryError{Message: "Glint can't describe a table function, since ClickHouse may then read from another server. It can describe a table, or a query in parentheses."}
	errStatement = &source.QueryError{Message: "Run one statement at a time."}
	errFormat    = &source.QueryError{Message: "Leave out FORMAT. Glint chooses how results are sent."}
	errOutfile   = &source.QueryError{Message: "Leave out INTO OUTFILE. Glint only reads."}
	errLargeRow  = &source.QueryError{Message: "A single row is larger than the result size limit. Select fewer or smaller columns."}
	errLong      = &source.QueryError{Message: "This SQL is too long. ClickHouse takes up to 128 KB."}
	errLost      = &source.QueryError{Message: "The connection to the database was lost while the query was running."}
)

// Query runs one statement that only reads. Writes are refused twice: by
// Glint, which reads the statement first, and by ClickHouse, which is told to.
func (cfg Config) Query(ctx context.Context, sql string, params []source.Param, limits source.Limits) (*source.Result, error) {
	if len(params) > 0 {
		return nil, errors.New("parameters aren't supported on ClickHouse yet")
	}
	tokens := clickhousesql.Tokens(sql)
	if !clickhousesql.Reads(tokens) {
		return nil, errReadOnly
	}
	if clickhousesql.DescribesFunction(tokens) {
		return nil, errDescribe
	}
	caller := ctx
	// ClickHouse enforces the time limit, which starts once it's awake.
	ctx, stop := context.WithTimeout(ctx, limits.Duration+limits.Wait+answerGrace)
	defer stop()
	start := time.Now()
	result, err := cfg.run(ctx, sql, tokens, limits)
	if err != nil {
		if caller.Err() != nil {
			return nil, caller.Err()
		}
		return nil, cfg.queryError(ctx, err, sql, tokens, limits)
	}
	result.Duration = time.Since(start)
	return result, nil
}

func (cfg Config) run(ctx context.Context, sql string, tokens []clickhousesql.Token, limits source.Limits) (*source.Result, error) {
	settings, err := cfg.settingsOf(ctx, sql, tokens)
	if err != nil {
		return nil, err
	}
	// ClickHouse counts bytes in its own way, and Glint then counts exactly.
	maxBytes := 4 * limits.Bytes
	for name, value := range map[string]string{
		"max_execution_time":    strconv.FormatFloat(limits.Duration.Seconds(), 'f', -1, 64),
		"timeout_overflow_mode": "throw",
		// One more than the limit shows whether there are more.
		"max_result_rows":      strconv.Itoa(limits.Rows + 1),
		"max_result_bytes":     strconv.Itoa(maxBytes),
		"result_overflow_mode": "break",
		"extremes":             "0",
		// Values are read as text, so numbers need no quotes to keep their digits.
		"output_format_json_quote_64bit_integers":   "0",
		"output_format_json_quote_decimals":         "0",
		"output_format_json_quote_denormals":        "1",
		"output_format_json_escape_forward_slashes": "0",
		"date_time_output_format":                   "simple",
	} {
		settings.Set(name, value)
	}
	res, err := cfg.send(ctx, sql, settings)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	// ClickHouse says which format it used, however it was asked for.
	if format := res.Header.Get("X-ClickHouse-Format"); format != "" && format != "JSONCompact" {
		return nil, errFormat
	}
	// It's room for every character to be escaped. Without this, one huge row
	// would fill Glint's memory.
	body := &io.LimitedReader{R: res.Body, N: int64(8*limits.Bytes + 1<<20)}
	result, err := read(body, limits)
	if err != nil {
		switch {
		case ctx.Err() != nil:
			return nil, ctx.Err()
		case errors.Is(err, errLargeRow):
			return nil, err
		case body.N > 0 || result == nil:
			return nil, errLost
		case len(result.Rows) == 0:
			return nil, errLargeRow
		}
		result.Truncated = true
	}
	if reached(res.Header, limits.Rows, maxBytes) {
		result.Truncated = true
	}
	if result.Truncated {
		// They can be of only the rows that ClickHouse sent.
		result.Totals = nil
	}
	return result, nil
}

// reached reports whether ClickHouse stopped at a limit.
func reached(header http.Header, rows, bytes int) bool {
	var sent struct {
		Rows  int64 `json:"result_rows,string"`
		Bytes int64 `json:"result_bytes,string"`
	}
	// Without it, Glint still counts the rows.
	if json.Unmarshal([]byte(header.Get("X-ClickHouse-Summary")), &sent) != nil {
		return false
	}
	return sent.Rows > int64(rows) || sent.Bytes >= int64(bytes)
}

// read reads a result one row at a time, up to the limits. After an error, the
// result has the rows before it.
func read(from io.Reader, limits source.Limits) (*source.Result, error) {
	in := json.NewDecoder(from)
	result := &source.Result{}
	if err := expect(in, '{'); err != nil {
		return nil, err
	}
	for in.More() {
		key, err := in.Token()
		if err != nil {
			return result, err
		}
		switch key {
		case "meta":
			var columns []struct{ Name, Type string }
			if err := in.Decode(&columns); err != nil {
				return nil, err
			}
			for _, c := range columns {
				result.Columns = append(result.Columns, source.ResultColumn{Name: c.Name, Type: shortType(c.Type)})
			}
		case "data":
			if err := expect(in, '['); err != nil {
				return result, err
			}
			size := 0
			for in.More() {
				if len(result.Rows) == limits.Rows {
					result.Truncated = true
					return result, nil
				}
				row, err := readRow(in, len(result.Columns))
				if err != nil {
					return result, err
				}
				for _, text := range row {
					if text != nil {
						size += len(*text)
					}
				}
				if size > limits.Bytes {
					if len(result.Rows) == 0 {
						return nil, errLargeRow
					}
					result.Truncated = true
					return result, nil
				}
				result.Rows = append(result.Rows, row)
			}
			if err := expect(in, ']'); err != nil {
				return result, err
			}
		case "totals":
			if result.Totals, err = readRow(in, len(result.Columns)); err != nil {
				return result, err
			}
		default:
			var other json.RawMessage
			if err := in.Decode(&other); err != nil {
				return result, err
			}
		}
	}
	return result, expect(in, '}')
}

func expect(in *json.Decoder, want json.Delim) error {
	got, err := in.Token()
	if err == nil && got != want {
		return errors.New("read a result: it isn't as expected")
	}
	return err
}

// readRow reads one row's values as text. A list, map, or tuple stays JSON.
func readRow(in *json.Decoder, columns int) ([]*string, error) {
	var values []json.RawMessage
	if err := in.Decode(&values); err != nil {
		return nil, err
	}
	if len(values) != columns {
		return nil, errors.New("read a result: a row isn't as wide as the others")
	}
	row := make([]*string, columns)
	for i, value := range values {
		text := string(value)
		switch {
		case text == "null":
			continue
		case text[0] == '"':
			if err := json.Unmarshal(value, &text); err != nil {
				return nil, err
			}
		}
		row[i] = &text
	}
	return row, nil
}

// shortType leaves out what doesn't change how a value reads, such as
// LowCardinality(Nullable(DateTime64(3))), which is datetime64.
func shortType(name string) string {
	for {
		outer, inner, has := strings.Cut(name, "(")
		if !has {
			return strings.ToLower(name)
		}
		inner = strings.TrimSuffix(inner, ")")
		switch outer {
		case "Nullable", "LowCardinality":
			name = inner
		case "SimpleAggregateFunction":
			// The function comes first, and can have commas of its own.
			tokens, depth, from := clickhousesql.Tokens(inner), 0, 0
			for _, t := range tokens {
				depth += t.Nesting()
				if depth == 0 && t.Text == "," {
					from = t.End
					break
				}
			}
			name = strings.TrimSpace(inner[from:])
		default:
			return strings.ToLower(outer)
		}
	}
}

// glintsOwn are settings that Glint chooses, because it relies on them.
var glintsOwn = map[string]bool{
	"readonly": true, "allow_ddl": true, "dialect": true, "extremes": true, "log_comment": true,
	"max_execution_time": true, "timeout_overflow_mode": true, "max_result_rows": true, "max_result_bytes": true, "result_overflow_mode": true,
	"add_http_cors_header": true, "enable_http_compression": true, "send_progress_in_http_headers": true,
	"cancel_http_readonly_queries_on_client_close": true, "wait_end_of_query": true, "default_format": true,
	"database": true, "user": true, "password": true, "role": true, "quota_key": true, "query": true, "query_id": true,
}

func isGlintsOwn(name string) bool {
	if glintsOwn[name] {
		return true
	}
	for _, start := range []string{"output_format_", "format_", "http_", "date_time_output_format", "date_time_64_output_format", "param_"} {
		if strings.HasPrefix(name, start) {
			return true
		}
	}
	return false
}

// settingsOf reads the settings at the end of a query, to send them beside it.
// While it's read-only, ClickHouse accepts settings in SQL only if they change
// nothing.
//
// It refuses those inside a subquery that the user may not change: newer
// versions of ClickHouse ignore them, and the result would be wrong without
// saying so.
func (cfg Config) settingsOf(ctx context.Context, sql string, tokens []clickhousesql.Token) (url.Values, error) {
	out := url.Values{}
	end, nested := clickhousesql.Settings(tokens)
	all := slices.Concat(end, nested)
	if len(all) == 0 {
		return out, nil
	}
	names := make([]string, len(all))
	for i, s := range all {
		if isGlintsOwn(s.Name) {
			return nil, &source.QueryError{Message: fmt.Sprintf("Leave out %s. Glint sets it.", s.Name), Position: position(sql, s.At)}
		}
		names[i] = quoteText(s.Name)
	}
	// HTTP also takes names that aren't settings, and one of them signs in as
	// another user. So only what ClickHouse lists is sent.
	rows, err := cfg.ask(ctx, "SELECT name, readonly FROM system.settings WHERE name IN ("+strings.Join(names, ", ")+")")
	if err != nil {
		return nil, err
	}
	fixed := map[string]bool{}
	for _, row := range rows {
		if len(row) != 2 {
			return nil, errors.New("read settings: a row isn't as expected")
		}
		fixed[row[0]] = row[1] != "0"
	}
	for _, s := range nested {
		if fixed[s.Name] {
			return nil, &source.QueryError{Message: "Move SETTINGS to the end of the query. There it applies to all of it.", Position: position(sql, s.At)}
		}
	}
	for _, s := range end {
		// ClickHouse explains a name it doesn't know.
		if _, known := fixed[s.Name]; known && s.Value != nil {
			out.Set(s.Name, *s.Value)
		}
	}
	return out, nil
}

// quoteText writes a text for SQL.
func quoteText(text string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, "'", `\'`).Replace(text) + "'"
}

// position turns a count of bytes from 0 into one of characters from 1.
func position(sql string, at int) int32 {
	return int32(utf8.RuneCountInString(sql[:min(max(at, 0), len(sql))])) + 1
}

var (
	settingRefused = regexp.MustCompile(`Cannot modify '([^']+)' setting in readonly mode`)
	syntaxAt       = regexp.MustCompile(`failed at position (\d+)`)
	neverClosed    = regexp.MustCompile(`(Single quoted string|Double quoted string|Back quoted string|Multiline comment) is not closed|Unmatched parentheses`)
	// scope is where a message goes on to repeat the query.
	scope      = regexp.MustCompile(` in scope |[.:] In scope |[.:] In query |: [Ww]hile (executing|processing) `)
	suggestion = regexp.MustCompile(`Maybe you meant.*$`)
)

// queryError explains why a query didn't run.
func (cfg Config) queryError(ctx context.Context, err error, sql string, tokens []clickhousesql.Token, limits source.Limits) error {
	var (
		queryErr *source.QueryError
		refused  *refusal
		op       *net.OpError
	)
	if errors.As(err, &queryErr) {
		return err
	}
	if !errors.As(err, &refused) {
		if ctx.Err() == nil && (errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.As(err, &op) && op.Op == "read") {
			return errLost
		}
		return cfg.explain(ctx, err)
	}
	// Some begin with who asked.
	message := strings.TrimPrefix(refused.message, cfg.Username+": ")
	switch refused.code {
	case codeSignIn, codeTooManyQueries:
		return cfg.explain(ctx, err)
	case codeUnknownDatabase:
		// Otherwise it's one that the SQL names.
		if strings.HasPrefix(message, "Database "+cfg.Database+" ") {
			return cfg.explain(ctx, err)
		}
	case codeTimeout:
		return &source.QueryError{Message: fmt.Sprintf("The query was cancelled because it ran for longer than %s.", limits.Duration)}
	case codeRequest:
		if strings.Contains(message, "Field value too long") {
			return errLong
		}
	case codeIntoOutfile:
		return errOutfile
	case codeReadonly:
		m := settingRefused.FindStringSubmatch(message)
		switch {
		case m == nil:
			return errElsewhere
		case isGlintsOwn(m[1]):
			return cfg.explain(ctx, err)
		}
		return &source.QueryError{Message: fmt.Sprintf("ClickHouse didn't accept %s here. Write it at the end of the query, with a value, as in SETTINGS %s = 1.", m[1], m[1])}
	case codeSyntax:
		if strings.Contains(message, "Multi-statements are not allowed") {
			return errStatement
		}
		if m := syntaxAt.FindStringSubmatch(message); m != nil {
			at, _ := strconv.Atoi(m[1])
			return syntaxError(sql, tokens, at-1, neverClosed.FindString(message))
		}
	}
	hint := ""
	if at := scope.FindStringIndex(message); at != nil {
		hint = strings.TrimRight(suggestion.FindString(message[at[0]:]), "?.")
		message = message[:at[0]]
	}
	message = strings.TrimRight(message, ".:, \n")
	if message == "" {
		message = "ClickHouse couldn't run this query"
	}
	return &source.QueryError{Message: message + ".", Hint: hint}
}

// syntaxError says where ClickHouse stopped reading. Its own message lists all
// that could have come next, which is most of the language.
func syntaxError(sql string, tokens []clickhousesql.Token, at int, why string) error {
	out := &source.QueryError{Position: position(sql, at)}
	next := slices.IndexFunc(tokens, func(t clickhousesql.Token) bool { return t.End > at })
	switch {
	case why != "":
		out.Message = "Syntax error: " + strings.ToLower(why[:1]) + why[1:] + "."
	case next < 0:
		out.Message = "Syntax error at the end of the query."
	default:
		text := tokens[next].Text
		if utf8.RuneCountInString(text) > 60 {
			text = string([]rune(text)[:60]) + "…"
		}
		out.Message = "Syntax error near “" + text + "”."
	}
	return out
}
