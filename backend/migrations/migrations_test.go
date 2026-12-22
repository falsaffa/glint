package migrations

import (
	"io/fs"
	"regexp"
	"strconv"
	"testing"
	"time"
)

// lastNumbered is the last migration named with a serial number. Those are
// merged, so they keep their names. Every later one is named by when it was
// made, in UTC, such as 20261222153000_add_widgets.sql, so branches made at
// the same time don't pick the same number.
const lastNumbered = 14

var (
	numbered = regexp.MustCompile(`^(\d{5})_[a-z0-9_]+\.sql$`)
	stamped  = regexp.MustCompile(`^(\d{14})_[a-z0-9_]+\.sql$`)
)

func TestMigrationsAreNamedByTime(t *testing.T) {
	names, err := fs.Glob(FS, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	// goose reads 00014 and 14 as the same version.
	seen := map[int64]string{}
	for _, name := range names {
		var version int64
		if m := numbered.FindStringSubmatch(name); m != nil {
			version, _ = strconv.ParseInt(m[1], 10, 64)
			if version < 1 || version > lastNumbered {
				t.Errorf("%s: name new migrations by the time, with `make migration name=...`", name)
			}
		} else if m := stamped.FindStringSubmatch(name); m != nil {
			version, _ = strconv.ParseInt(m[1], 10, 64)
			at, err := time.Parse("20060102150405", m[1])
			if err != nil || at.Before(time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)) || at.After(time.Now().UTC().Add(24*time.Hour)) {
				t.Errorf("%s: the prefix must be when it was made, in UTC, as YYYYMMDDHHMMSS", name)
			}
		} else {
			t.Errorf("%s: name it YYYYMMDDHHMMSS_what_it_does.sql, with `make migration name=...`", name)
			continue
		}
		if other, ok := seen[version]; ok {
			t.Errorf("%s and %s have the same version", name, other)
		}
		seen[version] = name
	}
}
