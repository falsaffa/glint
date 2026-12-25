package audit

import (
	"testing"
	"time"
)

func TestClock(t *testing.T) {
	noon := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	const ms = time.Millisecond
	// Each is how far ahead the database seems, and how far entries are moved.
	for name, heard := range map[string][][2]time.Duration{
		"an answer that takes longer changes nothing": {{-2 * ms, -2 * ms}, {-90 * ms, -2 * ms}, {-3 * ms, -2 * ms}},
		"a quicker one is closer to the truth":        {{-90 * ms, -90 * ms}, {-2 * ms, -2 * ms}},
		"the database's clock is ahead":               {{5000 * ms, 5000 * ms}, {4900 * ms, 5000 * ms}},
		"a clock was set back":                        {{-2 * ms, -2 * ms}, {-60_000 * ms, -60_000 * ms}, {-60_005 * ms, -60_000 * ms}},
		"a clock was set forward":                     {{-2 * ms, -2 * ms}, {60_000 * ms, 60_000 * ms}},
	} {
		t.Run(name, func(t *testing.T) {
			var c clock
			for _, h := range heard {
				c.hear(noon.Add(h[0]), noon)
				if got := c.database(noon).Sub(noon); got != h[1] {
					t.Errorf("after hearing %v, moved by %v, want %v", h[0], got, h[1])
				}
			}
		})
	}
}
