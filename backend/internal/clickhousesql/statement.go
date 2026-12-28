package clickhousesql

import (
	"math/big"
	"strconv"
	"strings"
)

// Reads reports whether a statement only reads, going by its words. ClickHouse
// can't be left to refuse the rest: even when it's read-only, it stops other
// people's queries when asked to.
func Reads(tokens []Token) bool {
	for i := range tokens[:max(len(tokens)-1, 0)] {
		// Newer versions take WITH before it.
		if tokens[i].Is("INSERT") && tokens[i+1].Is("INTO") {
			return false
		}
	}
	for _, t := range tokens {
		if t.Text == "(" {
			continue
		}
		for _, word := range []string{"SELECT", "WITH", "FROM", "SHOW", "DESCRIBE", "DESC", "EXISTS", "EXPLAIN"} {
			if t.Is(word) {
				return true
			}
		}
		return false
	}
	return false
}

// DescribesFunction reports whether a statement describes a table function,
// such as url(…). ClickHouse 24.8 then reads from other servers, even when it's
// read-only.
func DescribesFunction(tokens []Token) bool {
	i := 0
	for i < len(tokens) && tokens[i].Text == "(" {
		i++
	}
	if i == len(tokens) || !tokens[i].Is("DESCRIBE") && !tokens[i].Is("DESC") {
		return false
	}
	i++
	if i < len(tokens) && tokens[i].Is("TABLE") {
		i++
	}
	return i+1 < len(tokens) && (tokens[i].Kind == Word || tokens[i].Kind == Name) && tokens[i+1].Text == "("
}

// Setting is one that a query chooses for itself.
type Setting struct {
	Name string
	// Value is as HTTP takes it. Nil is DEFAULT, which only takes away what was
	// chosen elsewhere.
	Value *string
	// At is where its SETTINGS is, in bytes from 0.
	At int
}

// Settings reads what a query sets. ClickHouse applies the settings at the end
// to all of it, and those that are nested only to a part.
func Settings(tokens []Token) (end, nested []Setting) {
	depth := 0
	for i := 0; i < len(tokens); i++ {
		depth += tokens[i].Nesting()
		if !tokens[i].Is("SETTINGS") {
			continue
		}
		settings, after := clause(tokens, i)
		if len(settings) == 0 {
			continue
		}
		if depth == 0 && last(tokens[after:]) {
			end = append(end, settings...)
		} else {
			nested = append(nested, settings...)
		}
		i = after - 1
	}
	return end, nested
}

// clause reads the settings after the word SETTINGS, which is at i. What isn't
// a clause, such as a column named settings, has none.
func clause(tokens []Token, i int) (out []Setting, after int) {
	at := tokens[i].Start
	for i++; i+2 < len(tokens) && (tokens[i].Kind == Word || tokens[i].Kind == Name) && tokens[i+1].Text == "="; i++ {
		s := Setting{Name: tokens[i].Value(), At: at}
		i += 2
		from, depth := i, 0
		for ; i < len(tokens); i++ {
			depth += tokens[i].Nesting()
			// A value is one token, unless it has a sign or decimals or is a map.
			if depth < 0 || depth == 0 && i > from && !continues(tokens[i-1], tokens[i]) {
				break
			}
		}
		if i == from {
			return out, i
		}
		s.Value = value(tokens[from:i])
		out = append(out, s)
		if i == len(tokens) || tokens[i].Text != "," {
			return out, i
		}
	}
	return out, i
}

// continues reports whether two tokens are parts of one value, such as -0.5.
func continues(a, b Token) bool {
	return b.Nesting() < 0 || a.End == b.Start && (a.Kind == Symbol || b.Kind == Symbol) && b.Text != "," && b.Text != ";" && b.Nesting() == 0 && a.Nesting() == 0
}

// value writes a setting's value as HTTP takes it.
func value(tokens []Token) *string {
	if len(tokens) == 1 && tokens[0].Is("DEFAULT") {
		return nil
	}
	if len(tokens) == 1 && tokens[0].Kind == String {
		text := tokens[0].Value()
		return &text
	}
	var out strings.Builder
	for _, t := range tokens {
		out.WriteString(t.Text)
	}
	text := out.String()
	// HTTP takes 16, and not 0x10, 1e1, or 1_6, which SQL does.
	digits := text
	if len(text) > 1 && strings.Trim(text, "0123456789") == "" {
		// Go would read 010 as 8.
		digits = strings.TrimLeft(text[:len(text)-1], "0") + text[len(text)-1:]
	}
	if n, ok := new(big.Int).SetString(digits, 0); ok {
		text = n.String()
	} else if f, err := strconv.ParseFloat(text, 64); err == nil && f == float64(int64(f)) {
		text = strconv.FormatInt(int64(f), 10)
	}
	return &text
}

// last reports whether nothing follows that ClickHouse runs, so that settings
// before it are at the end.
func last(tokens []Token) bool {
	for i, t := range tokens {
		switch {
		case t.Text == ";", t.Is("FORMAT"), t.Is("INTO"):
			return true
		case t.Is("SETTINGS"):
			settings, after := clause(tokens, i)
			return len(settings) > 0 && last(tokens[after:])
		default:
			return false
		}
	}
	return true
}
