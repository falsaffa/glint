// Package analysis works out what a chart's values say: averages, trends,
// patterns, and what's different. The math is in analysis/, written in Rust and
// compiled to a WebAssembly file that the website runs too, so an answer is the
// same wherever it's asked.
package analysis

import (
	"context"
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/tetratelabs/wazero"
)

// `make generate` compiles it.
//
//go:embed analysis.wasm
var file []byte

const (
	// timeLimit is far more than any chart needs.
	timeLimit = 30 * time.Second
	// memoryLimit is for one run, in pages of 64 KB: 256 MB.
	memoryLimit = 4096
	// most is how many run at once. Others wait their turn.
	most = 4
)

var turns = make(chan struct{}, most)

var compiled = sync.OnceValues(func() (runner, error) {
	ctx := context.Background()
	runtime := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfig().
		WithCloseOnContextDone(true).
		WithMemoryLimitPages(memoryLimit))
	module, err := runtime.CompileModule(ctx, file)
	return runner{runtime, module}, err
})

type runner struct {
	runtime wazero.Runtime
	module  wazero.CompiledModule
}

// Request is a chart and its data. It matches Request in analysis/src/request.rs.
type Request struct {
	// Config is the chart's config, as JSON.
	Config    json.RawMessage `json:"config"`
	Columns   []Column        `json:"columns"`
	Rows      [][]*string     `json:"rows"`
	Truncated bool            `json:"truncated"`
	// Now is the time on the clock of the data's time zone, such as "2026-12-23T14:05".
	Now     string  `json:"now,omitempty"`
	Choices Choices `json:"choices"`
}

// Column is a column of the data. Its type is the database's own, such as "int8" in
// Postgres or "int64" in BigQuery.
type Column struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

// Choices are what an analysis is asked for. Whatever is empty comes from the
// chart's config, then from the defaults.
type Choices struct {
	Series       *int    `json:"series,omitempty"`
	Group        *string `json:"group,omitempty"`
	Confidence   int     `json:"confidence,omitempty"`
	MissingDates string  `json:"missingDates,omitempty"`
}

// run analyzes a chart, from JSON to JSON.
func run(ctx context.Context, request []byte) ([]byte, error) { return call(ctx, "analyze", request) }

// call gives one of the file's functions a request as JSON, and returns its
// answer as JSON. Each call gets a fresh copy, which can't reach files, the
// network, or other calls. The request and the answer hold a customer's data, so
// they're never in an error.
func call(ctx context.Context, function string, request []byte) ([]byte, error) {
	select {
	case turns <- struct{}{}:
		defer func() { <-turns }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	r, err := compiled()
	if err != nil {
		return nil, fmt.Errorf("compile the analysis: %w", err)
	}
	ctx, cancel := context.WithTimeout(ctx, timeLimit)
	defer cancel()
	instance, err := r.runtime.InstantiateModule(ctx, r.module, wazero.NewModuleConfig().WithName(""))
	if err != nil {
		return nil, fmt.Errorf("start the analysis: %w", err)
	}
	defer instance.Close(context.WithoutCancel(ctx))

	// Memory is counted in 32 bits here, which the limit above is far below.
	length := uint64(len(request))
	if length > memoryLimit*65536/4 {
		return nil, errors.New("the chart has too much data to analyze")
	}
	at, err := instance.ExportedFunction("reserve").Call(ctx, length)
	if err != nil {
		return nil, fmt.Errorf("make room for the analysis: %w", err)
	}
	if !instance.Memory().Write(uint32(at[0]), request) {
		return nil, errors.New("the analysis has no room for its request")
	}
	out, err := instance.ExportedFunction(function).Call(ctx, at[0], length)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", function, err)
	}
	header, ok := instance.Memory().Read(uint32(out[0]), 4)
	if !ok {
		return nil, errors.New("the analysis gave no answer")
	}
	answer, ok := instance.Memory().Read(uint32(out[0])+4, binary.LittleEndian.Uint32(header))
	if !ok {
		return nil, errors.New("the analysis gave a broken answer")
	}
	// The memory goes away with the instance.
	return append([]byte(nil), answer...), nil
}
