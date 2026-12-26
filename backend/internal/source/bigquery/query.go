package bigquery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/falsaffa/glint/backend/internal/googlesql"
	"github.com/falsaffa/glint/backend/internal/source"
)

const (
	// startWait is how long BigQuery may hold the first answer. It's short,
	// because that answer has the job's ID, which cancelling needs.
	startWait = time.Second
	// pollWait is how long BigQuery may hold each later answer.
	pollWait = 10 * time.Second
	// cancelTimeout is for cancelling after the person has moved on.
	cancelTimeout = 30 * time.Second
)

type job struct {
	ID       string `json:"jobId"`
	Location string `json:"location"`
}

type schema struct {
	Fields []field `json:"fields"`
}

// answer is what BigQuery says about a query, finished or not.
type answer struct {
	Job           job    `json:"jobReference"`
	Complete      bool   `json:"jobComplete"`
	StatementType string `json:"statementType"`
	Schema        schema `json:"schema"`
	Rows          []struct {
		Cells []cell `json:"f"`
	} `json:"rows"`
	PageToken string `json:"pageToken"`
}

type cell struct {
	Value json.RawMessage `json:"v"`
}

// Query runs one SELECT. Writes are refused twice: the token can only read, and
// the statement has to be a SELECT.
func (cfg Config) Query(ctx context.Context, sql string, params []source.Param, limits source.Limits) (*source.Result, error) {
	parameters, err := queryParameters(params)
	if err != nil {
		return nil, err
	}
	caller := ctx
	ctx, stop := context.WithTimeout(ctx, limits.Duration)
	defer stop()
	start := time.Now()
	result, err := cfg.run(ctx, sql, parameters, limits)
	switch {
	case err == nil:
		result.Duration = time.Since(start)
		return result, nil
	case caller.Err() != nil:
		return nil, caller.Err()
	case ctx.Err() != nil:
		return nil, timedOut(limits)
	}
	return nil, cfg.queryError(err, sql, limits)
}

func timedOut(limits source.Limits) error {
	return &source.QueryError{Message: fmt.Sprintf("The query was cancelled because it ran for longer than %s.", limits.Duration)}
}

func (cfg Config) run(ctx context.Context, sql string, parameters []map[string]any, limits source.Limits) (*source.Result, error) {
	if err := cfg.checkIsQuery(ctx, sql, parameters); err != nil {
		return nil, err
	}
	body := cfg.request(sql, parameters)
	body["timeoutMs"] = startWait.Milliseconds()
	// In case Glint stops before it can cancel.
	body["jobTimeoutMs"] = strconv.FormatInt(limits.Duration.Milliseconds(), 10)
	// One more than the limit shows whether there are more.
	body["maxResults"] = limits.Rows + 1

	// Starting goes on even if the person cancels, because only its answer says
	// which job to cancel.
	type started struct {
		answer answer
		err    error
	}
	starting := make(chan started, 1)
	go func() {
		var s started
		background, stop := context.WithTimeout(context.WithoutCancel(ctx), requestTimeout)
		defer stop()
		s.err = cfg.call(background, readScope, http.MethodPost, "/queries", nil, body, &s.answer)
		starting <- s
	}()
	var got answer
	select {
	case <-ctx.Done():
		go func() {
			if s := <-starting; s.err == nil && !s.answer.Complete {
				cfg.cancel(s.answer.Job)
			}
		}()
		return nil, ctx.Err()
	case s := <-starting:
		if s.err != nil {
			return nil, s.err
		}
		got = s.answer
	}
	running := got.Job
	for !got.Complete {
		next := answer{}
		q := url.Values{
			"location": {running.Location}, "maxResults": {strconv.Itoa(limits.Rows + 1)},
			"timeoutMs": {strconv.FormatInt(pollWait.Milliseconds(), 10)}, "formatOptions.timestampOutputFormat": {"ISO8601_STRING"},
		}
		if err := cfg.call(ctx, readScope, http.MethodGet, "/queries/"+url.PathEscape(running.ID), q, nil, &next); err != nil {
			if ctx.Err() != nil {
				go cfg.cancel(running)
			}
			return nil, err
		}
		got = next
	}

	result := &source.Result{}
	for _, f := range got.Schema.Fields {
		result.Columns = append(result.Columns, source.ResultColumn{Name: f.Name, Type: f.resultType()})
	}
	fields := got.Schema.Fields
	size := 0
	for {
		for _, r := range got.Rows {
			if len(result.Rows) == limits.Rows {
				result.Truncated = true
				return result, nil
			}
			row := make([]*string, len(fields))
			for i, c := range r.Cells {
				if i >= len(fields) {
					break
				}
				text, ok, err := fields[i].text(c.Value)
				if err != nil {
					return nil, err
				}
				if ok {
					row[i] = &text
					size += len(text)
				}
			}
			if size > limits.Bytes {
				result.Truncated = true
				return result, nil
			}
			result.Rows = append(result.Rows, row)
		}
		if got.PageToken == "" {
			return result, nil
		}
		q := url.Values{
			"location": {running.Location}, "pageToken": {got.PageToken}, "maxResults": {strconv.Itoa(limits.Rows + 1 - len(result.Rows))},
			"formatOptions.timestampOutputFormat": {"ISO8601_STRING"},
		}
		got = answer{}
		if err := cfg.call(ctx, readScope, http.MethodGet, "/queries/"+url.PathEscape(running.ID), q, nil, &got); err != nil {
			return nil, err
		}
	}
}

func (cfg Config) request(sql string, parameters []map[string]any) map[string]any {
	body := map[string]any{
		"query": sql, "useLegacySql": false,
		"formatOptions": map[string]any{"timestampOutputFormat": "ISO8601_STRING"},
		// So that Glint's queries can be found in Google's billing.
		"labels": map[string]string{"app": "glint"},
	}
	if cfg.MaxBytes > 0 {
		body["maximumBytesBilled"] = strconv.FormatInt(cfg.MaxBytes, 10)
	}
	if len(parameters) > 0 {
		body["parameterMode"] = "NAMED"
		body["queryParameters"] = parameters
	}
	return body
}

// cancel stops a job, which takes BigQuery up to 20 seconds. It's the only use
// of a token that could also write.
func (cfg Config) cancel(j job) {
	if j.ID == "" {
		return
	}
	ctx, stop := context.WithTimeout(context.Background(), cancelTimeout)
	defer stop()
	path := "/jobs/" + url.PathEscape(j.ID) + "/cancel"
	if err := cfg.call(ctx, cancelScope, http.MethodPost, path, url.Values{"location": {j.Location}}, nil, nil); err != nil {
		slog.Warn("couldn't cancel a BigQuery query, which stops by itself at the time limit", "error", err)
	}
}

var (
	errOneStatement = &source.QueryError{Message: "Run one statement at a time."}
	errReadOnly     = &source.QueryError{Message: "Glint only runs read-only queries, which start with SELECT, WITH, or FROM."}
)

// checkIsQuery refuses anything but a single SELECT. BigQuery decides about SQL
// that Glint can't read, with a dry run, which is free and runs nothing.
func (cfg Config) checkIsQuery(ctx context.Context, sql string, parameters []map[string]any) error {
	statement, err := googlesql.Parse(sql)
	if err == nil {
		if googlesql.IsQuery(statement) {
			return nil
		}
		return errReadOnly
	}
	kind, err := cfg.dryRun(ctx, sql, parameters)
	switch {
	case err != nil:
		return err
	case kind == "SELECT":
		return nil
	case kind == "SCRIPT":
		return errOneStatement
	}
	return errReadOnly
}

// dryRun has BigQuery check a statement without running it, and says what kind
// of statement it is.
func (cfg Config) dryRun(ctx context.Context, sql string, parameters []map[string]any) (string, error) {
	body := cfg.request(sql, parameters)
	body["dryRun"] = true
	delete(body, "maximumBytesBilled")
	var got answer
	err := cfg.call(ctx, readScope, http.MethodPost, "/queries", nil, body, &got)
	return got.StatementType, err
}

// Accepts reports whether BigQuery would run a statement. It's free.
func (cfg Config) Accepts(ctx context.Context, sql string) (bool, error) {
	kind, err := cfg.dryRun(ctx, sql, nil)
	var refused *apiError
	if errors.As(err, &refused) && refused.status == http.StatusBadRequest {
		return false, nil
	}
	if err != nil {
		return false, cfg.explain(err)
	}
	return kind == "SELECT", nil
}

// Check has BigQuery check a query without running it, which is free. Its error
// says what's wrong, as Query's does.
func (cfg Config) Check(ctx context.Context, sql string) error {
	if _, err := cfg.dryRun(ctx, sql, nil); err != nil {
		return cfg.queryError(err, sql, source.Limits{})
	}
	return nil
}

var paramTypes = map[source.Type]string{
	source.Date: "DATE", source.Clock: "DATETIME", source.Moment: "TIMESTAMP",
	source.Int16: "INT64", source.Int32: "INT64", source.Int64: "INT64",
	// It holds any number exactly, and compares with every number type.
	source.Decimal: "BIGNUMERIC",
	source.Bool:    "BOOL", source.Text: "STRING", source.UUID: "STRING",
}

// ParamName is how SQL refers to its nth parameter, counted from 1.
func ParamName(n int) string { return fmt.Sprintf("glint_%d", n) }

func queryParameters(params []source.Param) ([]map[string]any, error) {
	var out []map[string]any
	for i, p := range params {
		value, err := p.Format(p.Type)
		if err != nil {
			return nil, err
		}
		name := paramTypes[p.Type]
		if name == "" {
			return nil, fmt.Errorf("parameter %d has no type", i+1)
		}
		typ, val := map[string]any{"type": name}, map[string]any{"value": value.Text}
		if value.List != nil {
			values := make([]map[string]any, len(value.List))
			for j, text := range value.List {
				values[j] = map[string]any{"value": text}
			}
			typ, val = map[string]any{"type": "ARRAY", "arrayType": typ}, map[string]any{"arrayValues": values}
		}
		out = append(out, map[string]any{"name": ParamName(i + 1), "parameterType": typ, "parameterValue": val})
	}
	return out, nil
}

var (
	bytesNeeded = regexp.MustCompile(`(\d+) or higher required`)
	placeInSQL  = regexp.MustCompile(` at \[(\d+):(\d+)\]\s*$`)
)

// queryError explains why a query didn't run.
func (cfg Config) queryError(err error, sql string, limits source.Limits) error {
	var (
		queryErr *source.QueryError
		refused  *apiError
	)
	if errors.As(err, &queryErr) || !errors.As(err, &refused) {
		return err
	}
	switch {
	case refused.reason == "stopped" && strings.Contains(refused.message, "timed out"):
		return timedOut(limits)
	case refused.reason == "stopped":
		return &source.QueryError{Message: "The query was cancelled in BigQuery."}
	case refused.reason == "bytesBilledLimitExceeded":
		size := "more"
		if m := bytesNeeded.FindStringSubmatch(refused.message); m != nil {
			if n, err := strconv.ParseInt(m[1], 10, 64); err == nil {
				size = gigabytes(n)
			}
		}
		return &source.QueryError{
			Message: fmt.Sprintf("This query would read %s of data, and this connection allows %s for each query.", size, gigabytes(cfg.MaxBytes)),
			Hint:    "Select fewer columns, or a shorter period if the table is split by date. LIMIT usually doesn't help. Nothing was charged.",
		}
	case strings.Contains(refused.message, "Missing required OAuth scope"):
		return errReadOnly
	case refused.status == http.StatusUnauthorized, refused.reason == "accessNotConfigured",
		strings.Contains(refused.message, "bigquery.jobs.create"):
		return cfg.explain(err)
	case refused.status >= 500:
		return &source.QueryError{Message: "BigQuery had a problem while running the query. Try again in a moment."}
	}
	message, position := refused.message, int32(0)
	if m := placeInSQL.FindStringSubmatchIndex(message); m != nil {
		line, _ := strconv.Atoi(message[m[2]:m[3]])
		column, _ := strconv.Atoi(message[m[4]:m[5]])
		position = positionOf(sql, line, column)
		message = message[:m[0]]
	}
	if message == "" {
		message = "BigQuery couldn't run this query."
	}
	return &source.QueryError{Message: message, Position: position}
}

// gigabytes writes an amount of data. Google's price is for these units.
func gigabytes(n int64) string {
	const gb = 1 << 30
	switch size := float64(n) / gb; {
	case size >= 1024:
		return strconv.FormatFloat(size/1024, 'f', 1, 64) + " TB"
	case size >= 10:
		return strconv.FormatFloat(size, 'f', 0, 64) + " GB"
	case size >= 0.1:
		return strconv.FormatFloat(size, 'f', 1, 64) + " GB"
	default:
		return strconv.FormatFloat(size*1024, 'f', 0, 64) + " MB"
	}
}

// positionOf turns BigQuery's line and column into a count of characters, both
// from 1. BigQuery counts a tab as reaching the next multiple of 8 columns.
func positionOf(sql string, line, column int) int32 {
	atLine, atColumn, position := 1, 1, int32(1)
	for _, r := range sql {
		if atLine == line && atColumn >= column {
			return position
		}
		switch r {
		case '\n':
			if atLine == line {
				return position
			}
			atLine, atColumn = atLine+1, 1
		case '\t':
			atColumn += 8 - (atColumn-1)%8
		default:
			atColumn++
		}
		position++
	}
	if atLine == line {
		return position
	}
	return 0
}
