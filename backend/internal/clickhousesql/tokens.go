// Package clickhousesql reads ClickHouse's SQL.
package clickhousesql

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// Kind is what a token is.
type Kind int

const (
	// Symbol is punctuation, an operator, or what ClickHouse can't read.
	Symbol Kind = iota
	// Word is a keyword, a number, or a name without quotes.
	Word
	// Name is a name in quotes.
	Name
	// String is a text in quotes.
	String
)

// Token is a part of some SQL.
type Token struct {
	Kind Kind
	// Start and End count bytes from 0. End is after the token.
	Start, End int
	Text       string
}

// Is reports whether the token is a keyword, which is given in capitals.
func (t Token) Is(keyword string) bool {
	return t.Kind == Word && strings.EqualFold(t.Text, keyword)
}

// Tokens splits SQL as ClickHouse does, without its comments. It reads any
// text: a quote or comment that's never closed goes on to the end.
func Tokens(sql string) []Token {
	var out []Token
	for i := 0; i < len(sql); {
		kind, end := next(sql, i)
		if end < 0 {
			i = -end
			continue
		}
		out = append(out, Token{Kind: kind, Start: i, End: end, Text: sql[i:end]})
		i = end
	}
	return out
}

// next reads the token at i, and where it ends. For a space or a comment, the
// end is negative.
func next(sql string, i int) (Kind, int) {
	rest := sql[i:]
	upTo := func(end string, from int) int {
		if n := strings.Index(rest[from:], end); n >= 0 {
			return i + from + n + len(end)
		}
		return len(sql)
	}
	switch c := rest[0]; {
	// A # begins a comment only before a space or an exclamation mark.
	case strings.HasPrefix(rest, "--"), strings.HasPrefix(rest, "//"), strings.HasPrefix(rest, "# "), strings.HasPrefix(rest, "#!"):
		return 0, -upTo("\n", 0)
	// They don't nest.
	case strings.HasPrefix(rest, "/*"):
		return 0, -upTo("*/", 2)
	case c == '\'':
		return String, i + quoted(rest)
	case c == '"', c == '`':
		return Name, i + quoted(rest)
	case c == '$':
		// A text between two of the same $tag$.
		if n := strings.IndexByte(rest[1:], '$'); n >= 0 && strings.IndexFunc(rest[1:n+1], func(r rune) bool { return !wordRune(r) }) < 0 {
			tag := rest[:n+2]
			if m := strings.Index(rest[len(tag):], tag); m >= 0 {
				return String, i + 2*len(tag) + m
			}
		}
		return Symbol, i + 1
	case wordRune(rune(c)):
		n := strings.IndexFunc(rest, func(r rune) bool { return !wordRune(r) && r != '$' })
		if n < 0 {
			n = len(rest)
		}
		return Word, i + n
	case c < utf8.RuneSelf && !unicode.IsSpace(rune(c)):
		return Symbol, i + 1
	}
	r, size := utf8.DecodeRuneInString(rest)
	switch {
	// Curly quotes have no escapes.
	case r == '‘':
		return String, upTo("’", size)
	case r == '“':
		return Name, upTo("”", size)
	case unicode.IsSpace(r), unicode.Is(unicode.Cf, r), r == '\u180e':
		return 0, -(i + size)
	}
	return Symbol, i + size
}

// wordRune is whether ClickHouse takes r in a name without quotes.
func wordRune(r rune) bool {
	return r == '_' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z'
}

// quoted is how long the text in quotes is that s starts with. A quote inside
// is doubled, or follows a backslash.
func quoted(s string) int {
	for i := 1; i < len(s); i++ {
		switch s[i] {
		case '\\':
			i++
		case s[0]:
			if i+1 == len(s) || s[i+1] != s[0] {
				return i + 1
			}
			i++
		}
	}
	return len(s)
}

var escapes = map[byte]byte{'b': '\b', 'f': '\f', 'r': '\r', 'n': '\n', 't': '\t', '0': 0, 'a': '\a', 'v': '\v', 'e': 0x1b}

// Value is what a text or name says, without its quotes and escapes.
func (t Token) Value() string {
	s := t.Text
	if t.Kind != String && t.Kind != Name {
		return s
	}
	switch s[0] {
	case '$':
		tag := strings.IndexByte(s[1:], '$') + 2
		return s[tag : len(s)-tag]
	case '\'', '"', '`':
	default:
		s = strings.TrimPrefix(strings.TrimPrefix(s, "‘"), "“")
		return strings.TrimSuffix(strings.TrimSuffix(s, "’"), "”")
	}
	quote := s[0]
	s = s[1:]
	if strings.HasSuffix(s, string(quote)) {
		s = s[:len(s)-1]
	}
	var out strings.Builder
	for i := 0; i < len(s); i++ {
		switch {
		case s[i] == quote:
			// The second of two.
			i++
			out.WriteByte(quote)
		case s[i] == '\\' && i+1 < len(s):
			i++
			switch c := s[i]; {
			case c == 'x' && i+2 < len(s) && hex(s[i+1]) >= 0 && hex(s[i+2]) >= 0:
				out.WriteByte(byte(hex(s[i+1])<<4 | hex(s[i+2])))
				i += 2
			case c == 'N':
			default:
				if e, ok := escapes[c]; ok {
					out.WriteByte(e)
				} else {
					// ClickHouse keeps the backslash before anything else, as in \d.
					if c != '\\' && c != '\'' && c != '"' && c != '`' && c != '/' && c != '=' {
						out.WriteByte('\\')
					}
					out.WriteByte(c)
				}
			}
		default:
			out.WriteByte(s[i])
		}
	}
	return out.String()
}

func hex(c byte) int {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0')
	case c >= 'a' && c <= 'f':
		return int(c-'a') + 10
	case c >= 'A' && c <= 'F':
		return int(c-'A') + 10
	}
	return -1
}

// Nesting is how much deeper in brackets a token brings what follows.
func (t Token) Nesting() int {
	if t.Kind == Symbol {
		switch t.Text {
		case "(", "[", "{":
			return 1
		case ")", "]", "}":
			return -1
		}
	}
	return 0
}
