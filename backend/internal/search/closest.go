package search

import (
	"cmp"
	"slices"
	"strings"
)

// Named is something known by one or more names, such as a definition.
type Named struct {
	Names       []string
	Description string
}

// Close is how close a phrase came to something, from closest to furthest.
type Close int

const (
	// IsName means one of its names is the phrase.
	IsName Close = iota
	// HasName means the phrase has one of its names in it, as "paying
	// customers" has "customer".
	HasName
	// InName means one of its names has the phrase in it.
	InName
	// InDescription means only its description has the phrase in it.
	InDescription
	notClose
)

// Found is the item at Index in the list that was searched.
type Found struct {
	Index int
	Close
}

// Closest finds what a phrase such as "paying customers" could be about, the
// closest first. Capitals, accents, typos, and plurals don't matter, as when
// searching, but here a word has to be the whole word: "order" isn't "border".
func Closest(phrase string, list []Named) []Found {
	typed := split(phrase)
	if len(typed) == 0 {
		return nil
	}
	var out []Found
	for i, n := range list {
		best := notClose
		for _, name := range n.Names {
			words := split(name)
			if len(words) == 0 {
				continue
			}
			inName, hasName := allIn(typed, words), allIn(words, typed)
			switch {
			case inName && hasName:
				best = IsName
			case hasName:
				best = min(best, HasName)
			case inName:
				best = min(best, InName)
			}
		}
		if best == notClose && allIn(typed, split(n.Description)) {
			best = InDescription
		}
		if best != notClose {
			out = append(out, Found{i, best})
		}
	}
	slices.SortStableFunc(out, func(a, b Found) int { return cmp.Compare(a.Close, b.Close) })
	return out
}

// GroupSame groups words and phrases that are the same apart from capitals,
// accents, typos, and plurals. For each, it returns the index of the first one
// that it's the same as, which may be its own.
func GroupSame(phrases []string) []int {
	out, parts := make([]int, len(phrases)), make([][]word, len(phrases))
	for i, phrase := range phrases {
		parts[i], out[i] = split(phrase), i
		for j := range i {
			if out[j] == j && len(parts[j]) > 0 && allIn(parts[i], parts[j]) && allIn(parts[j], parts[i]) {
				out[i] = j
				break
			}
		}
	}
	return out
}

// allIn says whether each of words is the same as one of others.
func allIn(words, others []word) bool {
	return !slices.ContainsFunc(words, func(w word) bool {
		return !slices.ContainsFunc(others, func(o word) bool { return sameWord(w, o) })
	})
}

// sameWord says whether two words are the same, apart from typos and plurals.
func sameWord(a, b word) bool {
	if singular(a) == singular(b) {
		return true
	}
	// The one with fewer letters decides how many may be wrong.
	if len(a.folded) > len(b.folded) {
		a, b = b, a
	}
	allowed := typosAllowed(a)
	if allowed == 0 || a.folded[0] != b.folded[0] || b.digits {
		return false
	}
	return startDistances(a.folded, b.folded)[len(b.folded)] <= allowed
}

// singular takes the usual endings off a plural. It needn't be a word, only the
// same for both.
func singular(w word) string {
	s := string(w.folded)
	switch {
	case len(w.folded) < 4 || strings.HasSuffix(s, "ss"):
		return s
	case strings.HasSuffix(s, "ies"):
		return strings.TrimSuffix(s, "ies") + "y"
	}
	return strings.TrimSuffix(s, "s")
}
