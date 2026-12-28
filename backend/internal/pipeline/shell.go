package pipeline

import (
	"bytes"
	"encoding/json"
	"strings"
	"unicode"
)

// fromShell writes a query from MongoDB's shell, such as
// db.orders.aggregate([{$match: {status: 'paid'}}]), as Glint's JSON. It's
// only for the error that says how to write it: Glint never runs what it
// writes. Anything it doesn't know, it leaves alone.
func fromShell(text string) (string, bool) {
	toks, ok := shellTokens(text)
	if !ok || len(toks) < 6 || toks[0].text != "db" || toks[1].text != "." {
		return "", false
	}
	i := 2
	var collection string
	switch {
	case toks[i].kind == word && toks[i].text == "getCollection" && i+3 < len(toks) &&
		toks[i+1].text == "(" && toks[i+2].kind == quoted && toks[i+3].text == ")":
		collection, i = toks[i+2].text, i+4
	case toks[i].kind == word:
		collection, i = toks[i].text, i+1
	default:
		return "", false
	}
	if i+2 >= len(toks) || toks[i].text != "." || toks[i+2].text != "(" {
		return "", false
	}
	method := toks[i+1].text
	if method != "aggregate" && method != "find" {
		return "", false
	}
	// The arguments, up to the bracket that closes the call.
	i += 3
	var args [][]token
	var arg []token
	depth := 0
	for ; i < len(toks); i++ {
		t := toks[i]
		if depth == 0 && (t.text == ")" || t.text == ",") {
			if len(arg) > 0 {
				args = append(args, arg)
			}
			arg = nil
			if t.text == ")" {
				break
			}
			continue
		}
		switch t.text {
		case "(", "[", "{":
			depth++
		case ")", "]", "}":
			depth--
		}
		arg = append(arg, t)
	}
	if i >= len(toks) {
		return "", false
	}
	// Only a semicolon may follow.
	for _, t := range toks[i+1:] {
		if t.text != ";" {
			return "", false
		}
	}
	var stages []string
	switch {
	case method == "aggregate" && len(args) >= 1:
		pipeline, ok := shellJSON(args[0])
		if !ok || !strings.HasPrefix(pipeline, "[") {
			return "", false
		}
		stages = append(stages, pipeline)
	case method == "find" && len(args) <= 2:
		for n, arg := range args {
			value, ok := shellJSON(arg)
			if !ok {
				return "", false
			}
			stages = append(stages, `[{"`+[]string{"$match", "$project"}[n]+`": `+value+`}]`)
		}
	default:
		return "", false
	}
	// The stages joined into one pipeline.
	var all []json.RawMessage
	for _, s := range stages {
		var part []json.RawMessage
		if json.Unmarshal([]byte(s), &part) != nil {
			return "", false
		}
		all = append(all, part...)
	}
	name, _ := json.Marshal(collection)
	list, _ := json.Marshal(all)
	var out bytes.Buffer
	if json.Indent(&out, []byte(`{"collection": `+string(name)+`, "pipeline": `+string(list)+`}`), "", "  ") != nil {
		return "", false
	}
	return out.String(), true
}

type tokenKind int

const (
	punct tokenKind = iota
	word
	quoted
	number
)

type token struct {
	kind tokenKind
	text string
}

// shellTokens splits the shell's JavaScript into the few kinds of token that
// its queries use.
func shellTokens(text string) ([]token, bool) {
	var toks []token
	r := []rune(text)
	for i := 0; i < len(r); {
		c := r[i]
		switch {
		case unicode.IsSpace(c):
			i++
		case c == '/' && i+1 < len(r) && r[i+1] == '/':
			for i < len(r) && r[i] != '\n' {
				i++
			}
		case c == '/' && i+1 < len(r) && r[i+1] == '*':
			j := i + 2
			for j+1 < len(r) && (r[j] != '*' || r[j+1] != '/') {
				j++
			}
			if j+1 >= len(r) {
				return nil, false
			}
			i = j + 2
		case c == '"' || c == '\'':
			var b strings.Builder
			j := i + 1
			for ; j < len(r) && r[j] != c; j++ {
				if r[j] == '\\' && j+1 < len(r) {
					j++
					switch r[j] {
					case 'n':
						b.WriteRune('\n')
					case 't':
						b.WriteRune('\t')
					default:
						b.WriteRune(r[j])
					}
					continue
				}
				b.WriteRune(r[j])
			}
			if j >= len(r) {
				return nil, false
			}
			toks = append(toks, token{quoted, b.String()})
			i = j + 1
		case c == '-' || unicode.IsDigit(c):
			j := i + 1
			for j < len(r) && (unicode.IsDigit(r[j]) || strings.ContainsRune(".eE+-", r[j])) {
				j++
			}
			toks = append(toks, token{number, string(r[i:j])})
			i = j
		case c == '$' || c == '_' || unicode.IsLetter(c):
			j := i + 1
			for j < len(r) && (r[j] == '$' || r[j] == '_' || unicode.IsLetter(r[j]) || unicode.IsDigit(r[j])) {
				j++
			}
			toks = append(toks, token{word, string(r[i:j])})
			i = j
		case strings.ContainsRune("{}[](),:;.", c):
			toks = append(toks, token{punct, string(c)})
			i++
		default:
			return nil, false
		}
	}
	return toks, true
}

// shellJSON writes one of the shell's values as JSON.
func shellJSON(toks []token) (string, bool) {
	var b strings.Builder
	quote := func(s string) string {
		q, _ := json.Marshal(s)
		return string(q)
	}
	for i := 0; i < len(toks); i++ {
		t := toks[i]
		next := func(n int) token {
			if i+n < len(toks) {
				return toks[i+n]
			}
			return token{}
		}
		switch {
		case t.kind == punct && (t.text == "," && (next(1).text == "}" || next(1).text == "]")):
			// A trailing comma, which JSON doesn't allow.
		case t.kind == punct:
			b.WriteString(t.text)
		case (t.kind == word || t.kind == quoted) && next(1).text == ":":
			b.WriteString(quote(t.text))
		case t.kind == quoted:
			b.WriteString(quote(t.text))
		case t.kind == number:
			b.WriteString(t.text)
		case t.text == "true" || t.text == "false" || t.text == "null":
			b.WriteString(t.text)
		case t.text == "new" && next(1).text == "Date":
			// new Date("…") is read with the Date that follows.
		case next(1).text == "(" && next(3).text == ")" && (next(2).kind == quoted || next(2).kind == number):
			value := next(2).text
			var key string
			switch t.text {
			case "ISODate", "Date":
				key = "$date"
				if dayOnly.MatchString(value) {
					value += "T00:00:00Z"
				}
			case "ObjectId":
				key = "$oid"
			case "NumberLong":
				key = "$numberLong"
			case "NumberInt":
				key = "$numberInt"
			case "NumberDecimal":
				key = "$numberDecimal"
			default:
				return "", false
			}
			b.WriteString(`{` + quote(key) + `: ` + quote(value) + `}`)
			i += 3
		default:
			return "", false
		}
	}
	out := b.String()
	if !json.Valid([]byte(out)) {
		return "", false
	}
	return out, true
}
