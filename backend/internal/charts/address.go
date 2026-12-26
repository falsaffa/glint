package charts

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// filterValue is a value for a filter, however the API holds it.
type filterValue interface {
	GetTime() *glintv1.TimeRange
	GetText() *glintv1.TextValues
	GetNumber() *glintv1.NumberRange
	GetBoolean() *glintv1.BoolValue
	GetAny() *glintv1.AnyValue
	GetGrain() *glintv1.TimeGrain
}

// AddToAddress puts a filter's value into a page's address, such as
// ?f.abc=last-30-day, so that a link opens the page with it. The website reads
// it in website/src/features/filters/address.ts.
func AddToAddress(address url.Values, filterID string, value filterValue) {
	if text := writeValue(value); text != "" {
		address.Set("f."+filterID, text)
	}
}

func writeValue(value filterValue) string {
	switch {
	case value.GetAny() != nil:
		return "any"
	case value.GetGrain() != nil:
		if value.GetGrain().Unit == glintv1.GrainUnit_GRAIN_UNIT_UNSPECIFIED {
			return ""
		}
		return "by-" + strings.ToLower(strings.TrimPrefix(value.GetGrain().Unit.String(), "GRAIN_UNIT_"))
	case value.GetBoolean() != nil:
		return strconv.FormatBool(value.GetBoolean().Value)
	case value.GetText() != nil:
		var list strings.Builder
		enc := json.NewEncoder(&list)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(value.GetText().Values); err != nil {
			return ""
		}
		kind := "in"
		if value.GetText().Negated {
			kind = "not-in"
		}
		return kind + ":" + strings.TrimSpace(list.String())
	case value.GetNumber() != nil:
		from, to := value.GetNumber().From, value.GetNumber().To
		return "n:" + writeRange(from.GetValue(), from.GetInclusive(), to.GetValue(), to.GetInclusive())
	case value.GetTime() != nil:
		return writeTime(value.GetTime())
	}
	return ""
}

func writeTime(period *glintv1.TimeRange) string {
	switch {
	case period.GetAllTime() != nil:
		return "all"
	case period.GetAbsolute() != nil:
		from, to := period.GetAbsolute().From, period.GetAbsolute().To
		return writeRange(from.GetValue(), from.GetInclusive(), to.GetValue(), to.GetInclusive())
	case period.GetRelative() != nil:
		relative := period.GetRelative()
		unit := strings.ToLower(strings.TrimPrefix(relative.Unit.String(), "TIME_UNIT_"))
		switch relative.Kind {
		case glintv1.RelativeKind_RELATIVE_KIND_LAST:
			return fmt.Sprintf("last-%d-%s", relative.Count, unit)
		case glintv1.RelativeKind_RELATIVE_KIND_THIS:
			return "this-" + unit
		case glintv1.RelativeKind_RELATIVE_KIND_PREVIOUS:
			return "previous-" + unit
		}
	}
	return ""
}

// writeRange writes [from,to), with a square bracket beside an end it includes.
func writeRange(from string, includesFrom bool, to string, includesTo bool) string {
	left, right := "(", ")"
	if includesFrom {
		left = "["
	}
	if includesTo {
		right = "]"
	}
	return left + from + "," + to + right
}
