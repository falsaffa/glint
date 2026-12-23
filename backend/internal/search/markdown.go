package search

import (
	"regexp"
	"strings"
)

// markdownText is some Markdown and its words. Its marks are removed only once
// a word matches, since that takes far longer than matching.
type markdownText struct {
	written    []word
	markdown   string
	plain      string
	plainWords []word
	stripped   bool
}

func markdownTexts(list []string) []markdownText {
	out := make([]markdownText, len(list))
	for i, markdown := range list {
		out[i] = markdownText{markdown: markdown, written: split(markdown)}
	}
	return out
}

// find is like the function, but for what people see: not a link's address.
func (m *markdownText) find(typed word) (how, string) {
	if h, _ := find(typed, m.markdown, m.written); h == no {
		return no, ""
	}
	if !m.stripped {
		m.plain, m.stripped = stripMarkdown(m.markdown), true
		m.plainWords = split(m.plain)
	}
	return find(typed, m.plain, m.plainWords)
}

var (
	// A link or an image, whose words stay and whose address goes.
	links = regexp.MustCompile(`!?\[([^\[\]]*)\]\([^()\s]*(?:\s+"[^"]*")?\)`)
	// What starts a line: headings, quotes, lists, and checklists.
	lineStarts = regexp.MustCompile(`(?m)^[ \t]*(?:(?:#{1,6}|>|[-*+]|\d{1,9}[.)])[ \t]+)+(?:\[[ xX]\][ \t]+)?`)
	// Lines with only marks: rules, fences, and the line under a table's header.
	// A fence's language goes too.
	markLines = regexp.MustCompile("(?m)^[ \t]*(?:[-*_=|: \t]{3,}|(?:```|~~~).*)$")
	// Emphasis, code, and the edges of a table's cells.
	marks = regexp.MustCompile("\\*+|~~|`+|\\|")
	// Underscores mark emphasis only at the ends of words: order_items keeps its own.
	underscores = regexp.MustCompile(`(^|[^\p{L}\p{N}_])_+|_+($|[^\p{L}\p{N}_])`)
)

// stripMarkdown removes Markdown's marks, to search a text and show part of it.
// It only has to read well: the website shows the result as plain text.
func stripMarkdown(s string) string {
	s = markLines.ReplaceAllString(s, "")
	s = links.ReplaceAllString(s, "$1")
	s = lineStarts.ReplaceAllString(s, "")
	s = marks.ReplaceAllString(s, " ")
	s = underscores.ReplaceAllString(s, "$1$2")
	return strings.Join(strings.Fields(s), " ")
}
