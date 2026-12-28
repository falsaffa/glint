package clickhouse

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/falsaffa/glint/backend/internal/clickhousesql"
	"github.com/falsaffa/glint/backend/internal/source"
)

// Placeholder is how SQL for Query refers to its nth parameter, counted from 1.
// ClickHouse wants the type there too, which Query adds.
func Placeholder(n int) string { return "{" + paramName(n) + "}" }

func paramName(n int) string { return "glint_" + strconv.Itoa(n) }

// WithTypes adds each parameter's type to its placeholder, as in {glint_1:Date}.
func WithTypes(sql string, typeOf func(n int) string) string {
	var out strings.Builder
	at := 0
	tokens := clickhousesql.Tokens(sql)
	for i := 1; i+1 < len(tokens); i++ {
		digits, ok := strings.CutPrefix(tokens[i].Text, "glint_")
		if n, err := strconv.Atoi(digits); ok && err == nil && tokens[i-1].Text == "{" && tokens[i+1].Text == "}" {
			out.WriteString(sql[at:tokens[i].End] + ":" + typeOf(n))
			at = tokens[i].End
		}
	}
	return out.String() + sql[at:]
}

// maxField is the most that ClickHouse takes in one field of a form.
const maxField = 128 << 10

// fill writes the parameters as fields of the request, and their types in the SQL.
func fill(sql string, params []source.Param) (string, map[string]string, error) {
	if len(params) == 0 {
		return sql, nil, nil
	}
	types, fields := make([]string, len(params)), map[string]string{}
	for i, p := range params {
		value, err := p.Format(p.Type)
		if err != nil {
			return "", nil, err
		}
		typ, text, err := write(p.Type, value)
		if err != nil {
			return "", nil, err
		}
		if len(text) >= maxField {
			return "", nil, &source.QueryError{Message: "A filter has too many values for ClickHouse, which takes up to 128 KB of them. Choose fewer."}
		}
		types[i], fields["param_"+paramName(i+1)] = typ, text
	}
	return WithTypes(sql, func(n int) string {
		if n < 1 || n > len(types) {
			return "String"
		}
		return types[n-1]
	}), fields, nil
}

// write gives a value as ClickHouse reads it, and the type to send it as.
func write(typ source.Type, value source.Value) (as, text string, err error) {
	if value.List != nil {
		return "Array(String)", list(value.List), nil
	}
	switch typ {
	case source.Date:
		// It holds more days than Date, and ClickHouse compares the two as days.
		return "Date32", value.Text, nil
	case source.Moment:
		at, err := time.Parse("2006-01-02 15:04:05.999999Z07:00", value.Text)
		if err != nil {
			return "", "", fmt.Errorf("a time isn't as expected: %w", err)
		}
		return "DateTime64(6, 'UTC')", at.UTC().Format("2006-01-02 15:04:05.000000"), nil
	case source.Bool:
		return "Bool", value.Text, nil
	case source.Float32:
		// As ClickHouse stores it, so that 0.1 is equal to 0.1.
		return "Float32", value.Text, nil
	case source.Float64:
		return "Float64", value.Text, nil
	case source.Decimal, source.Number:
		as, text = number(typ, value.Text)
		return as, text, nil
	}
	return "", "", errors.New("a parameter has no type")
}

// number sends a whole number as one, since ClickHouse compares it exactly with
// every kind of number. Any other goes to a Decimal as one, digit by digit, and
// otherwise as a Float64, which is what ClickHouse makes of 1.5 in SQL.
func number(typ source.Type, text string) (as, sent string) {
	float, err := strconv.ParseFloat(text, 64)
	if err != nil || strings.ContainsAny(text, "eE") && (float > 1e70 || float < -1e70 || float != 0 && float < 1e-70 && float > -1e-70) {
		return "Float64", text
	}
	exact, ok := new(big.Rat).SetString(text)
	if !ok {
		return "Float64", text
	}
	const digits = 76 // of an Int256 or a Decimal
	if exact.IsInt() {
		if whole := exact.Num().String(); len(strings.TrimPrefix(whole, "-")) <= digits {
			return "Int256", whole
		}
		return "Float64", text
	}
	// A number with a fraction that ends has few enough places.
	places, ends := exact.FloatPrec()
	written := exact.FloatString(places)
	size := len(strings.TrimLeft(strings.ReplaceAll(strings.TrimPrefix(written, "-"), ".", ""), "0"))
	if ends && places <= digits && size <= digits && (typ == source.Decimal || size > 15) {
		return fmt.Sprintf("Decimal(%d, %d)", digits, places), written
	}
	return "Float64", text
}

var escaped = strings.NewReplacer(`\`, `\\`, "'", `\'`, "\t", `\t`, "\n", `\n`, "\r", `\r`, "\x00", `\0`)

func list(values []string) string {
	var out strings.Builder
	out.WriteByte('[')
	for i, v := range values {
		if i > 0 {
			out.WriteByte(',')
		}
		out.WriteString("'" + escaped.Replace(v) + "'")
	}
	out.WriteByte(']')
	return out.String()
}

// TypeAsked says what type a column holds, such as Nullable(DateTime). The SQL
// asks by giving the column to lower in a list, as in lower([created_at]), which
// ClickHouse refuses. Nothing runs. It's "" when ClickHouse doesn't say.
func (cfg Config) TypeAsked(ctx context.Context, sql string, limits source.Limits) (string, error) {
	tokens := clickhousesql.Tokens(sql)
	if !clickhousesql.Reads(tokens) {
		return "", errReadOnly
	}
	caller := ctx
	ctx, stop := context.WithTimeout(ctx, limits.Duration+limits.Wait+answerGrace)
	defer stop()
	settings, err := cfg.settingsOf(ctx, sql, tokens)
	if err == nil {
		settings.Set("max_execution_time", strconv.FormatFloat(limits.Duration.Seconds(), 'f', -1, 64))
		settings.Set("timeout_overflow_mode", "throw")
		err = cfg.explained(ctx, "EXPLAIN "+sql, settings)
	}
	if err == nil {
		return "", nil
	}
	if caller.Err() != nil {
		return "", caller.Err()
	}
	var refused *refusal
	if errors.As(err, &refused) && refused.code == codeIllegalType {
		return listed(refused.message), nil
	}
	return "", cfg.queryError(ctx, err, sql, tokens, limits)
}

func (cfg Config) explained(ctx context.Context, sql string, settings url.Values) error {
	res, err := cfg.send(ctx, sql, nil, settings)
	if err != nil {
		return err
	}
	return res.Body.Close()
}

// listed is the type inside the first Array(…) in a message, before it goes on
// to repeat the query.
func listed(message string) string {
	message, _, _ = strings.Cut(message, "In scope")
	const start = "Array("
	i := strings.Index(message, start)
	if i < 0 {
		return ""
	}
	message = message[i:]
	depth := 0
	for _, t := range clickhousesql.Tokens(message) {
		if depth += t.Nesting(); depth == 0 && t.Text == ")" {
			return message[len(start):t.Start]
		}
	}
	return ""
}
