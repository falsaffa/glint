package analysis

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
)

// Analysis is what a chart's values say. These types match the ones in
// analysis/src, which say more about each.
type Analysis struct {
	// Problem is why there's nothing at all, if there isn't.
	Problem  string    `json:"problem"`
	Settings *Settings `json:"settings"`
	Step     string    `json:"step"`
	Summary  *Summary  `json:"summary"`
	// Limit is why there's only a summary, if so.
	Limit           *Limit    `json:"limit"`
	Notes           []Note    `json:"notes"`
	Trend           *Trend    `json:"trend"`
	Change          *Change   `json:"change"`
	Patterns        []Pattern `json:"patterns"`
	Values          []Judged  `json:"values"`
	OutsideByChance *float64  `json:"outsideByChance"`
	Latest          *Period   `json:"latest"`
	Periods         []Period  `json:"periods"`
}

// Settings are the choices an analysis was made with.
type Settings struct {
	Series       int     `json:"series"`
	Group        *string `json:"group"`
	Confidence   int     `json:"confidence"`
	MissingDates string  `json:"missingDates"`
}

type Summary struct {
	Count      int     `json:"count"`
	Average    float64 `json:"average"`
	Median     float64 `json:"median"`
	Lowest     Extreme `json:"lowest"`
	Highest    Extreme `json:"highest"`
	MiddleLow  float64 `json:"middleLow"`
	MiddleHigh float64 `json:"middleHigh"`
	Pulled     bool    `json:"pulled"`
}

type Extreme struct {
	Value float64 `json:"value"`
	At    *string `json:"at"`
}

type Limit struct {
	Code  string `json:"code"`
	At    string `json:"at"`
	Count int    `json:"count"`
	Of    int    `json:"of"`
	Have  int    `json:"have"`
	Need  int    `json:"need"`
}

type Note struct {
	Code    string `json:"code"`
	At      string `json:"at"`
	Count   int    `json:"count"`
	Of      int    `json:"of"`
	Weekday int    `json:"weekday"`
}

type Range struct {
	Value float64 `json:"value"`
	Low   float64 `json:"low"`
	High  float64 `json:"high"`
}

type Trend struct {
	Direction string  `json:"direction"`
	Per       string  `json:"per"`
	Amount    Range   `json:"amount"`
	Share     *Range  `json:"share"`
	Overall   *Range  `json:"overall"`
	Chance    float64 `json:"chance"`
}

type Change struct {
	At     string   `json:"at"`
	Before float64  `json:"before"`
	After  float64  `json:"after"`
	Share  *float64 `json:"share"`
}

type Pattern struct {
	Kind    string `json:"kind"`
	Repeats bool   `json:"repeats"`
	// Clear is whether chance hardly explains the differences.
	Clear bool   `json:"clear"`
	Parts []Part `json:"parts"`
}

type Part struct {
	Part   int      `json:"part"`
	Amount float64  `json:"amount"`
	Share  *float64 `json:"share"`
}

// Judged is a value, compared with what's expected of it.
type Judged struct {
	At       string   `json:"at"`
	Value    float64  `json:"value"`
	Filled   bool     `json:"filled"`
	Expected float64  `json:"expected"`
	Trend    float64  `json:"trend"`
	Low      *float64 `json:"low"`
	High     *float64 `json:"high"`
	Place    string   `json:"place"`
	Far      bool     `json:"far"`
}

type Period struct {
	Kind     string  `json:"kind"`
	From     string  `json:"from"`
	To       string  `json:"to"`
	Count    int     `json:"count"`
	Of       int     `json:"of"`
	Average  float64 `json:"average"`
	Expected float64 `json:"expected"`
	Low      float64 `json:"low"`
	High     float64 `json:"high"`
	Place    string  `json:"place"`
	Chance   float64 `json:"chance"`
}

// Run analyzes a chart. Its errors never hold the chart's data.
func Run(ctx context.Context, request Request) (*Analysis, error) {
	answer, err := RunJSON(ctx, request)
	if err != nil {
		return nil, err
	}
	var out Analysis
	if err := json.Unmarshal(answer, &out); err != nil {
		return nil, errUnreadable
	}
	return &out, nil
}

// Neither says more, since the message underneath could quote a value.
var (
	errUnreadable = errors.New("the analysis gave an answer that can't be read")
	errUnclear    = errors.New("the analysis didn't understand its request")
)

// RunJSON is Run, with the answer as the website's own analysis gives it.
func RunJSON(ctx context.Context, request Request) ([]byte, error) {
	return ask(ctx, "analyze", request)
}

// ask gives one of the file's functions a request, and returns its answer.
func ask(ctx context.Context, function string, request any) ([]byte, error) {
	text, err := json.Marshal(request)
	if err != nil {
		return nil, fmt.Errorf("write the request for the analysis: %w", err)
	}
	answer, err := call(ctx, function, text)
	if err != nil {
		return nil, err
	}
	var out struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(answer, &out); err != nil {
		return nil, errUnreadable
	}
	if out.Error != "" {
		return nil, errUnclear
	}
	return answer, nil
}
