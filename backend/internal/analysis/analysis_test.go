package analysis

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"sync"
	"testing"
	"time"
)

type example struct {
	Name    string
	Request json.RawMessage
	Answer  any
}

func examples(t *testing.T) []example {
	t.Helper()
	text, err := os.ReadFile("testdata/examples.json")
	if err != nil {
		t.Fatal(err)
	}
	var all []example
	if err := json.Unmarshal(text, &all); err != nil {
		t.Fatal(err)
	}
	return all
}

// The website wrote the answers, so this says both get the same ones.
func TestAnswersMatchTheWebsites(t *testing.T) {
	var wait sync.WaitGroup
	for _, e := range examples(t) {
		wait.Go(func() {
			answer, err := run(t.Context(), e.Request)
			if err != nil {
				t.Errorf("%s: %v", e.Name, err)
				return
			}
			var got any
			if err := json.Unmarshal(answer, &got); err != nil {
				t.Errorf("%s: %v", e.Name, err)
			}
			if !reflect.DeepEqual(got, e.Answer) {
				t.Errorf("%s: the server's answer differs from the website's", e.Name)
			}
		})
	}
	wait.Wait()
}

func TestRequestsMatchTheFormat(t *testing.T) {
	for _, e := range examples(t) {
		var request Request
		if err := json.Unmarshal(e.Request, &request); err != nil {
			t.Fatal(err)
		}
		text, err := json.Marshal(request)
		if err != nil {
			t.Fatal(err)
		}
		answer, err := run(t.Context(), text)
		if err != nil {
			t.Fatal(err)
		}
		var got any
		if err := json.Unmarshal(answer, &got); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(got, e.Answer) {
			t.Errorf("%s: the answer changed on its way through Request", e.Name)
		}
	}
}

func TestStopsWhenNobodyWaits(t *testing.T) {
	// Enough rows to still be at it when the time is up.
	rows := make([][]*string, 200_000)
	for i := range rows {
		x := fmt.Sprint(i)
		rows[i] = []*string{&x, &x}
	}
	request, err := json.Marshal(Request{
		Config:  json.RawMessage(`{"type":"series","x":{"column":"x"},"series":[{"type":"line","column":"y"}]}`),
		Columns: []Column{{Name: "x"}, {Name: "y"}}, Rows: rows,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := run(t.Context(), request); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, err := run(ctx, request); err == nil {
		t.Fatal("it should have stopped")
	} else if errors.Is(err, context.DeadlineExceeded) && time.Since(start) > 5*time.Second {
		t.Fatal("it took too long to stop")
	}
}
