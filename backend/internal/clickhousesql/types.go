package clickhousesql

import "strings"

// ShortType leaves out what doesn't change how a value reads, such as
// LowCardinality(Nullable(DateTime64(3))), which is datetime64.
func ShortType(name string) string {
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
			tokens, depth, from := Tokens(inner), 0, 0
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
