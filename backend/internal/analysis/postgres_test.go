package analysis_test

import (
	"encoding/json"
	"fmt"
	"math"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/falsaffa/glint/backend/internal/analysis"
	"github.com/falsaffa/glint/backend/internal/testdb"
)

// People can check Glint's numbers with their own database, so they're the same.
func TestTheNumbersMatchPostgres(t *testing.T) {
	db, err := pgx.Connect(t.Context(), testdb.NewSource(t))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close(t.Context())

	for name, make := range map[string]func(i int) (day int, value float64){
		"a year of days":  func(i int) (int, float64) { return i, 5000 + 11*float64(i) + 900*math.Sin(float64(i*i)) },
		"uneven dates":    func(i int) (int, float64) { return i * i % 97, 300 + 40*math.Cos(float64(i*7)) },
		"negative values": func(i int) (int, float64) { return 3 * i, -20 + 70*math.Sin(float64(i*i)) },
		"tiny values":     func(i int) (int, float64) { return i, 1e-7 * (3 + math.Sin(float64(i*i))) },
	} {
		for _, count := range []int{2, 3, 10, 365} {
			t.Run(fmt.Sprintf("%s, %d of them", name, count), func(t *testing.T) {
				var days, values []string
				var rows [][]*string
				for i := range count {
					day, value := make(i)
					days = append(days, time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).AddDate(0, 0, day).Format(time.DateOnly))
					values = append(values, fmt.Sprintf("%.12f", value))
				}
				for i := range days {
					rows = append(rows, []*string{&days[i], &values[i]})
				}
				got, err := analysis.Run(t.Context(), analysis.Request{
					Config:  json.RawMessage(`{"type":"series","x":{"column":"day"},"series":[{"type":"line","column":"sales"}]}`),
					Columns: []analysis.Column{{Name: "day"}, {Name: "sales"}},
					Rows:    rows,
					Choices: analysis.Choices{Percentiles: []float64{12.5, 90}},
				})
				if err != nil {
					t.Fatal(err)
				}
				var average, median, low, high, deviation, slope, squared float64
				err = db.QueryRow(t.Context(), `
					SELECT avg(y), percentile_cont(0.5) WITHIN GROUP (ORDER BY y),
						percentile_cont(0.125) WITHIN GROUP (ORDER BY y), percentile_cont(0.9) WITHIN GROUP (ORDER BY y),
						stddev(y), regr_slope(y, x), regr_r2(y, x)
					FROM (
						SELECT (day::date - '2026-01-01')::float8 AS x, value::float8 AS y
						FROM unnest($1::text[], $2::text[]) AS made(day, value)
					) AS numbers`, days, values).
					Scan(&average, &median, &low, &high, &deviation, &slope, &squared)
				if err != nil {
					t.Fatal(err)
				}
				gotSlope := got.Trend.Slope
				if got.Trend.Per == "hour" {
					gotSlope *= 24
				}
				for what, pair := range map[string][2]float64{
					"average":            {got.Summary.Average, average},
					"median":             {got.Summary.Median, median},
					"12.5th percentile":  {got.Summary.Percentiles[0].Value, low},
					"90th percentile":    {got.Summary.Percentiles[1].Value, high},
					"standard deviation": {*got.Summary.Deviation, deviation},
					"slope":              {gotSlope, slope},
					"R²":                 {*got.Trend.RSquared, squared},
				} {
					if math.Abs(pair[0]-pair[1]) > 1e-8*math.Max(math.Abs(pair[1]), deviation) {
						t.Errorf("%s: got %v, and Postgres has %v", what, pair[0], pair[1])
					}
				}
			})
		}
	}
}
