package dashboards

import "fmt"

// maxCacheMinutes is a day.
const maxCacheMinutes = 24 * 60

// CheckCacheMinutes refuses a time that results can't be kept for. Nil is fine:
// it's not a choice.
func CheckCacheMinutes(minutes *int32) error {
	if minutes != nil && (*minutes < 0 || *minutes > maxCacheMinutes) {
		return invalid("Keep results for up to 24 hours, or 0 minutes to not keep them.")
	}
	return nil
}

// CacheLabel is how the audit log writes how long results are kept.
func CacheLabel(minutes int32) string {
	switch {
	case minutes == 0:
		return "Not at all"
	case minutes == 1:
		return "For 1 minute"
	case minutes == 60:
		return "For 1 hour"
	case minutes%60 == 0:
		return fmt.Sprintf("For %d hours", minutes/60)
	}
	return fmt.Sprintf("For %d minutes", minutes)
}

func (d Dashboard) cacheLabel() string {
	if d.CacheMinutes == nil {
		return "As Glint does"
	}
	return CacheLabel(*d.CacheMinutes)
}
