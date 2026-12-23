package bigquery

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
)

// resultType names a result column's type, in lowercase, such as int64. An
// array or a record is only that, since its whole type can be very long.
func (f field) resultType() string {
	switch {
	case f.Mode == "REPEATED":
		return "array"
	case f.isRecord():
		return "struct"
	}
	return strings.ToLower(f.elementType())
}

// text writes a value of the field for a result. ok is false for a null.
func (f field) text(raw json.RawMessage) (text string, ok bool, err error) {
	if isNull(raw) {
		return "", false, nil
	}
	if f.Mode == "REPEATED" || f.isRecord() {
		var b bytes.Buffer
		if err := f.json(&b, raw); err != nil {
			return "", false, err
		}
		return b.String(), true, nil
	}
	if err := json.Unmarshal(raw, &text); err != nil {
		return "", false, fmt.Errorf("a %s value wasn't text", f.Type)
	}
	return f.scalar(text), true, nil
}

func isNull(raw json.RawMessage) bool { return len(raw) == 0 || string(raw) == "null" }

// scalar writes one value that isn't an array or a record. Times are written
// as people write them in SQL: with a space before the clock, and no more of a
// second than there is.
func (f field) scalar(text string) string {
	switch f.Type {
	case "TIMESTAMP":
		if utc, ok := strings.CutSuffix(text, "Z"); ok {
			return trimSeconds(strings.Replace(utc, "T", " ", 1)) + "+00"
		}
	case "DATETIME":
		return trimSeconds(strings.Replace(text, "T", " ", 1))
	}
	return text
}

// trimSeconds drops zeros that end a fraction of a second.
func trimSeconds(text string) string {
	if !strings.Contains(text, ".") {
		return text
	}
	return strings.TrimSuffix(strings.TrimRight(text, "0"), ".")
}

// json writes a value as JSON. BigQuery sends records and arrays without their
// fields' names, which come from the schema.
func (f field) json(b *bytes.Buffer, raw json.RawMessage) error {
	if isNull(raw) {
		b.WriteString("null")
		return nil
	}
	if f.Mode == "REPEATED" {
		var items []cell
		if err := json.Unmarshal(raw, &items); err != nil {
			return fmt.Errorf("an array of %s wasn't a list", f.Type)
		}
		element := f
		element.Mode = ""
		b.WriteByte('[')
		for i, item := range items {
			if i > 0 {
				b.WriteByte(',')
			}
			if err := element.json(b, item.Value); err != nil {
				return err
			}
		}
		b.WriteByte(']')
		return nil
	}
	if f.isRecord() {
		var record struct {
			Cells []cell `json:"f"`
		}
		if err := json.Unmarshal(raw, &record); err != nil || len(record.Cells) != len(f.Fields) {
			return fmt.Errorf("a record didn't have its %d fields", len(f.Fields))
		}
		b.WriteByte('{')
		for i, inner := range f.Fields {
			if i > 0 {
				b.WriteByte(',')
			}
			writeString(b, inner.Name)
			b.WriteByte(':')
			if err := inner.json(b, record.Cells[i].Value); err != nil {
				return err
			}
		}
		b.WriteByte('}')
		return nil
	}
	var text string
	if err := json.Unmarshal(raw, &text); err != nil {
		return fmt.Errorf("a %s value wasn't text", f.Type)
	}
	switch f.elementType() {
	case "INT64", "FLOAT64", "NUMERIC", "BIGNUMERIC", "BOOL", "JSON":
		// Written as they are, which keeps every digit. NaN and infinity aren't JSON.
		if json.Valid([]byte(text)) {
			b.WriteString(text)
			return nil
		}
	}
	writeString(b, f.scalar(text))
	return nil
}

func writeString(b *bytes.Buffer, s string) {
	encoder := json.NewEncoder(b)
	encoder.SetEscapeHTML(false)
	// Encoding a string can't fail.
	_ = encoder.Encode(s)
	b.Truncate(b.Len() - 1) // the encoder's newline
}
