package mongodb

import (
	"fmt"
	"strconv"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/falsaffa/glint/backend/internal/source"
)

// placeholder is the key that filters write where a parameter's value goes,
// as in {"$glintParam": 1}.
const placeholder = "$glintParam"

// paramValues are the parameters' values as BSON, of the type each says.
func paramValues(params []source.Param) ([]any, error) {
	values := make([]any, len(params))
	for i, p := range params {
		v, err := p.Format(p.Type)
		if err != nil {
			return nil, err
		}
		if values[i], err = bsonValue(p.Type, v); err != nil {
			return nil, fmt.Errorf("parameter %d: %w", i+1, err)
		}
	}
	return values, nil
}

// momentLayout is how filters write a moment.
const momentLayout = "2006-01-02 15:04:05.999999Z07:00"

func bsonValue(typ source.Type, v source.Value) (any, error) {
	if v.List != nil {
		if typ != source.Text {
			return nil, fmt.Errorf("a list of %s", typ)
		}
		list := make(bson.A, len(v.List))
		for i, s := range v.List {
			list[i] = s
		}
		return list, nil
	}
	switch typ {
	case source.Moment:
		t, err := time.Parse(momentLayout, v.Text)
		if err != nil {
			return nil, err
		}
		return bson.NewDateTimeFromTime(t), nil
	case source.Text:
		return v.Text, nil
	case source.Int64:
		return strconv.ParseInt(v.Text, 10, 64)
	case source.Float64:
		return strconv.ParseFloat(v.Text, 64)
	case source.Decimal:
		return bson.ParseDecimal128(v.Text)
	case source.Bool:
		return strconv.ParseBool(v.Text)
	}
	return nil, fmt.Errorf("no BSON type for %q", typ)
}

// fill puts each parameter's value where its placeholder is. The values are
// BSON already, so none is read as part of the query.
func fill(v any, values []any, used []bool) (any, error) {
	switch v := v.(type) {
	case bson.D:
		if len(v) == 1 && v[0].Key == placeholder {
			n, ok := placeholderNumber(v[0].Value)
			if !ok || n < 1 || n > len(values) {
				return nil, &source.QueryError{Message: "A query can't have " + placeholder + " in it: Glint writes it, where a filter's value goes."}
			}
			used[n-1] = true
			return values[n-1], nil
		}
		out := make(bson.D, len(v))
		for i, e := range v {
			value, err := fill(e.Value, values, used)
			if err != nil {
				return nil, err
			}
			out[i] = bson.E{Key: e.Key, Value: value}
		}
		return out, nil
	case bson.A:
		out := make(bson.A, len(v))
		for i, item := range v {
			value, err := fill(item, values, used)
			if err != nil {
				return nil, err
			}
			out[i] = value
		}
		return out, nil
	}
	return v, nil
}

func placeholderNumber(v any) (int, bool) {
	switch n := v.(type) {
	case int32:
		return int(n), true
	case int64:
		return int(n), true
	}
	return 0, false
}
