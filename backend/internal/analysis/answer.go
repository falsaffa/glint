package analysis

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
)

// Analysis has the numbers behind a chart. These types match the ones in
// analysis/src, which say more about each.
type Analysis struct {
	// Problem is why there's nothing at all, if there isn't.
	Problem  string    `json:"problem"`
	Settings *Settings `json:"settings"`
	// Axis is what X holds: dates, numbers, or names.
	Axis    string   `json:"axis"`
	Notes   []Note   `json:"notes"`
	Summary *Summary `json:"summary"`
	Trend   *Trend   `json:"trend"`
	Range   *Range   `json:"range"`
	Values  []Placed `json:"values"`
}

// Settings are the choices an analysis was made with.
type Settings struct {
	Series       int       `json:"series"`
	Group        *string   `json:"group"`
	Confidence   int       `json:"confidence"`
	Percentiles  []float64 `json:"percentiles"`
	LeaveOutLast bool      `json:"leaveOutLast"`
}

type Note struct {
	Code  string  `json:"code"`
	Count int     `json:"count"`
	At    *string `json:"at"`
}

type Summary struct {
	Count       int          `json:"count"`
	Average     float64      `json:"average"`
	Median      float64      `json:"median"`
	Percentiles []Percentile `json:"percentiles"`
	Lowest      Extreme      `json:"lowest"`
	Highest     Extreme      `json:"highest"`
	Deviation   *float64     `json:"deviation"`
}

type Percentile struct {
	Percent float64 `json:"percent"`
	Value   float64 `json:"value"`
}

type Extreme struct {
	Value float64 `json:"value"`
	At    *string `json:"at"`
}

type Trend struct {
	Start            float64  `json:"start"`
	End              float64  `json:"end"`
	Share            *float64 `json:"share"`
	Per              string   `json:"per"`
	Slope            float64  `json:"slope"`
	RSquared         *float64 `json:"rSquared"`
	RSquaredByChance float64  `json:"rSquaredByChance"`
}

type Range struct {
	Width  float64  `json:"width"`
	Share  *float64 `json:"share"`
	Inside int      `json:"inside"`
}

// Placed is a value, with the trend line and the range where it is.
type Placed struct {
	At    *string  `json:"at"`
	Value float64  `json:"value"`
	Trend *float64 `json:"trend"`
	Low   *float64 `json:"low"`
	High  *float64 `json:"high"`
	Place string   `json:"place"`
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
	return read(answer)
}

// read returns an answer unless it says that something went wrong.
func read(answer []byte) ([]byte, error) {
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
