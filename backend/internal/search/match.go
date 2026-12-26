package search

import (
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// word is a word of some text, folded so that capitals and accents don't matter.
type word struct {
	folded []rune
	// from and to are where each folded rune came from in the text, in bytes.
	from, to []int
	digits   bool
}

// piece is what folded runes [0, n) from start are in the text.
func (w word) piece(text string, start, n int) string {
	return text[w.from[start]:w.to[start+n-1]]
}

// split finds the words in text: runs of letters and digits. An apostrophe is
// skipped, so "Ada's" is one word, "adas".
func split(text string) []word {
	var (
		words []word
		w     word
	)
	end := func() {
		if len(w.folded) > 0 {
			words = append(words, w)
		}
		w = word{}
	}
	add := func(r rune, from, to int) {
		switch {
		case unicode.IsLetter(r), unicode.IsNumber(r):
			w.folded = append(w.folded, unicode.ToLower(r))
			w.from, w.to = append(w.from, from), append(w.to, to)
			w.digits = w.digits || unicode.IsNumber(r)
		case unicode.IsMark(r):
			// An accent belongs to the letter before it.
			if n := len(w.to); n > 0 {
				w.to[n-1] = to
			}
		case r == '\'' || r == '’':
		default:
			end()
		}
	}
	for i, r := range text {
		to := i + utf8.RuneLen(r)
		if r == utf8.RuneError {
			end()
			continue
		}
		if r < utf8.RuneSelf {
			add(r, i, to)
			continue
		}
		for _, part := range norm.NFKD.String(string(r)) {
			add(part, i, to)
		}
	}
	end()
	return words
}

// how is how well a word matched, from worst to best.
type how int

const (
	no how = iota
	typoStart
	typo
	inside
	start
	whole
)

// typosAllowed is how many letters of a word may be wrong.
func typosAllowed(w word) int {
	switch n := len(w.folded); {
	// 2025 isn't a misspelled 2026.
	case w.digits, n < 4:
		return 0
	case n < 8:
		return 1
	default:
		return 2
	}
}

// compare says how the typed word matches one in a text, and which of its
// runes, from start, it matched.
func compare(typed, w word) (h how, from, n int) {
	q, t := typed.folded, w.folded
	if len(q) <= len(t) {
		if slices.Equal(q, t[:len(q)]) {
			if len(q) == len(t) {
				return whole, 0, len(q)
			}
			return start, 0, len(q)
		}
		// One letter is in the middle of nearly everything.
		if len(q) > 1 {
			for i := 1; i+len(q) <= len(t); i++ {
				if slices.Equal(q, t[i:i+len(q)]) {
					return inside, i, len(q)
				}
			}
		}
	}
	allowed := typosAllowed(typed)
	if allowed == 0 || q[0] != t[0] || len(t) < len(q)-allowed {
		return no, 0, 0
	}
	distances := startDistances(q, t[:min(len(t), len(q)+allowed)])
	if len(t) < len(distances) && distances[len(t)] <= allowed {
		return typo, 0, len(t)
	}
	best := 0
	for n := max(1, len(q)-allowed); n < len(distances); n++ {
		if distances[n] <= allowed && (best == 0 || distances[n] <= distances[best]) {
			best = n
		}
	}
	if best == 0 {
		return no, 0, 0
	}
	return typoStart, 0, best
}

// startDistances returns how many edits turn q into each start of t: item n is
// for its first n runes. An edit adds, drops, or changes a rune, or swaps two
// beside each other.
func startDistances(q, t []rune) []int {
	before, last, row := make([]int, len(t)+1), make([]int, len(t)+1), make([]int, len(t)+1)
	for j := range last {
		last[j] = j
	}
	for i := 1; i <= len(q); i++ {
		row[0] = i
		for j := 1; j <= len(t); j++ {
			change := 1
			if q[i-1] == t[j-1] {
				change = 0
			}
			row[j] = min(last[j]+1, row[j-1]+1, last[j-1]+change)
			if i > 1 && j > 1 && q[i-1] == t[j-2] && q[i-2] == t[j-1] {
				row[j] = min(row[j], before[j-2]+1)
			}
		}
		before, last, row = last, row, before
	}
	return last
}

// find returns how a typed word best matches a text, and the piece it matched.
func find(typed word, text string, words []word) (how, string) {
	best, piece := no, ""
	for _, w := range words {
		if h, from, n := compare(typed, w); h > best {
			best, piece = h, w.piece(text, from, n)
		}
	}
	return best, piece
}

// fields of an item. A match in the name counts most, and one in its folder's
// name least.
type field int

const (
	inName field = iota
	inContents
	inDescription
	inTag
	inText
	inFolder
)

// points are for a match in each field. They add up over the words typed.
func points(f field, h how) int {
	base := [...]int{inName: 100, inContents: 40, inDescription: 40, inTag: 40, inText: 40, inFolder: 10}[f]
	return base + 5*int(h)
}

// text is what an item is matched on.
type text struct {
	name, description, folder string
	contents                  []string
	texts                     []string // Markdown
	tags                      []string
}

// match is how an item matched a query.
type match struct {
	// typos is how many of the words typed match only if misspelled.
	typos int
	score int
	// These are empty if the name says why it matched.
	description  string
	text         string // without its Markdown marks
	tag          string
	content      string
	moreContents int
	// pieces are the texts that matched, as written.
	pieces []string
}

// better orders matches: any without a typo come first.
func (m match) better(o match) bool {
	if m.typos != o.typos {
		return m.typos < o.typos
	}
	return m.score > o.score
}

// matchText matches every word typed against an item. It reports false if one
// doesn't match, or if they match only the folder it's in.
func matchText(typed []word, t text) (match, bool) {
	var (
		m           match
		own         bool
		nameWords   = split(t.name)
		folderWords = split(t.folder)
		description = split(t.description)
		contents    = make([][]word, len(t.contents))
		tags        = make([][]word, len(t.tags))
		// scores of each of the contents, for the words that only they match.
		scores    = make([]int, len(t.contents))
		described string
		// The text that matched, and the piece of it that did.
		textMatched, textPiece string
		texts                  []markdownText
	)
	for i, c := range t.contents {
		contents[i] = split(c)
	}
	for i, tag := range t.tags {
		tags[i] = split(tag)
	}
	for _, q := range typed {
		var (
			inWhich string
			tagOf   string // the tag that matched
			at      = inFolder
			best    = no
			piece   string
		)
		// A match without a typo beats any with one, and otherwise the first
		// field beats the next.
		consider := func(f field, h how, p string) {
			own = own || h > no && f != inFolder
			if h > no && (best == no || best < inside && h >= inside) {
				at, best, piece = f, h, p
			}
		}
		h, p := find(q, t.name, nameWords)
		consider(inName, h, p)
		if best < inside {
			bestContent, contentPiece := no, ""
			for i, c := range contents {
				if h, p := find(q, t.contents[i], c); h > bestContent {
					bestContent, contentPiece = h, p
				}
			}
			consider(inContents, bestContent, contentPiece)
			h, p = find(q, t.description, description)
			consider(inDescription, h, p)
			bestTag, tagPiece := no, ""
			for i, w := range tags {
				if h, p := find(q, t.tags[i], w); h > bestTag {
					bestTag, tagPiece, tagOf = h, p, t.tags[i]
				}
			}
			consider(inTag, bestTag, tagPiece)
			if best < inside && len(t.texts) > 0 {
				// Only now, since most words match something shorter.
				if texts == nil {
					texts = markdownTexts(t.texts)
				}
				bestText, textFound := no, ""
				for i := range texts {
					if h, p := texts[i].find(q); h > bestText {
						bestText, textFound, inWhich = h, p, texts[i].plain
					}
				}
				consider(inText, bestText, textFound)
			}
			h, p = find(q, t.folder, folderWords)
			consider(inFolder, h, p)
		}
		if best == no {
			return match{}, false
		}
		if best < inside {
			m.typos++
		}
		m.score += points(at, best)
		switch at {
		case inContents:
			for i, c := range contents {
				// Typos count only if nothing matched without one.
				if h, _ := find(q, t.contents[i], c); h > no && (h >= inside) == (best >= inside) {
					scores[i] += points(at, h)
				}
			}
		case inText:
			if textMatched == "" {
				textMatched, textPiece = inWhich, piece
			}
		case inDescription:
			if described == "" {
				described = piece
			}
		case inTag:
			if m.tag == "" {
				m.tag = tagOf
			}
		}
		if at != inFolder && !slices.Contains(m.pieces, piece) {
			m.pieces = append(m.pieces, piece)
		}
	}
	if !own {
		return match{}, false
	}
	// The whole name, and nothing more, was typed.
	if slices.EqualFunc(typed, nameWords, func(a, b word) bool { return slices.Equal(a.folded, b.folded) }) {
		m.score += 1000
	}
	best := -1
	for i, s := range scores {
		if s == 0 {
			continue
		}
		if best < 0 || s > scores[best] {
			best = i
		}
		m.moreContents++
	}
	if best >= 0 {
		m.moreContents--
		m.content = t.contents[best]
	}
	if described != "" {
		m.description = excerpt(t.description, described)
	}
	if textMatched != "" {
		m.text = excerpt(textMatched, textPiece)
	}
	return m, true
}

// excerpt cuts a long text down to what's around piece, at spaces.
func excerpt(text, piece string) string {
	const before, after = 40, 100
	text = strings.Join(strings.Fields(text), " ")
	at := strings.Index(text, piece)
	from, to := max(0, at-before), min(len(text), max(0, at)+len(piece)+after)
	if from > 0 {
		if i := strings.IndexByte(text[from:at], ' '); i >= 0 {
			from += i + 1
		}
	}
	if to < len(text) {
		if i := strings.LastIndexByte(text[max(0, at)+len(piece):to], ' '); i >= 0 {
			to = max(0, at) + len(piece) + i
		}
	}
	// Without a space to cut at, the ends may be within a character.
	out := strings.ToValidUTF8(text[from:to], "")
	if from > 0 {
		out = "…" + out
	}
	if to < len(text) {
		out += "…"
	}
	return out
}
