package audit

import "time"

// clock turns Glint's times into the database's, whose clock can differ.
//
// Glint hears what time the database has a moment after it was that, so the
// database always seems a little further behind than it is, by a different
// amount each time. The least so far is the closest to the truth. Using that
// for every entry keeps them in order, however long the database takes to
// answer, and never makes one later than it was, so nothing noted before a
// change is saved as after it.
type clock struct {
	// ahead is how far the database's clock is ahead of Glint's, or behind if
	// it's negative.
	ahead time.Duration
	known bool
}

// changed is how much further behind the database has to seem before its
// clock, or Glint's, must have been set. No answer takes this long unless the
// database is in trouble.
const changed = time.Second

// hear takes the time the database had, and Glint's when it heard that.
func (c *clock) hear(database, glint time.Time) {
	ahead := database.Sub(glint)
	if !c.known || ahead > c.ahead || c.ahead-ahead > changed {
		c.ahead, c.known = ahead, true
	}
}

// database is what time the database had when Glint's clock was at t.
func (c *clock) database(t time.Time) time.Time {
	return t.Add(c.ahead)
}
