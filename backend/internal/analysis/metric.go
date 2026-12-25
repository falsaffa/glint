package analysis

import (
	"context"
	"encoding/json"
)

// MetricRequest is a metric's chart, its data, and numbers to compare with it.
// It matches Asked in analysis/src/metric.rs.
type MetricRequest struct {
	Request
	AddsUp bool `json:"addsUp"`
	// Length is how long each period is, if that's known already.
	Length string `json:"length,omitempty"`
	// From is in the dates asked for, and To isn't. They're times on the clock
	// of the data's time zone, and empty if open or not known.
	From      string  `json:"from,omitempty"`
	To        string  `json:"to,omitempty"`
	// Now is the time now on the same clock, such as "2026-12-23T14:05".
	Now       string  `json:"now,omitempty"`
	Yours     []Yours `json:"yours,omitempty"`
	YourTotal string  `json:"yourTotal,omitempty"`
}

// Yours is a number to compare with a metric's, for the period with a date in it.
type Yours struct {
	At    string `json:"at"`
	Value string `json:"value"`
}

// Facts are what a metric's chart says for some dates. They match Facts in
// analysis/src/metric.rs, which says more about each.
type Facts struct {
	Length        string     `json:"length"`
	Total         string     `json:"total"`
	Cut           []string   `json:"cut"`
	Unfinished    string     `json:"unfinished"`
	Compared      []Compared `json:"compared"`
	ComparedTotal *Compared  `json:"comparedTotal"`
	// Obstacle is why nothing, or not the total, could be compared.
	Obstacle string `json:"obstacle"`
}

// Compared is one of a metric's numbers beside another. Whatever there's none
// of is empty.
type Compared struct {
	At         string `json:"at"`
	Metric     string `json:"metric"`
	Yours      string `json:"yours"`
	Difference string `json:"difference"`
	Percent    string `json:"percent"`
}

// Metric works out what a metric's chart says for some dates, and how other
// numbers differ from it.
func Metric(ctx context.Context, request MetricRequest) (*Facts, error) {
	answer, err := ask(ctx, "metric", request)
	if err != nil {
		return nil, err
	}
	var out Facts
	if err := json.Unmarshal(answer, &out); err != nil {
		return nil, errUnreadable
	}
	return &out, nil
}
