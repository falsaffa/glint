package bigquery

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/falsaffa/glint/backend/internal/source"
)

// readers is how many tables are read at once. BigQuery describes one table at
// a time.
const readers = 20

type tableReference struct {
	ProjectID string `json:"projectId"`
	DatasetID string `json:"datasetId"`
	TableID   string `json:"tableId"`
}

type listedTable struct {
	Reference tableReference `json:"tableReference"`
	Type      string         `json:"type"`
}

// field is a column, or a field inside a record.
type field struct {
	Name        string  `json:"name"`
	Type        string  `json:"type"`
	Mode        string  `json:"mode"`
	Description string  `json:"description"`
	Fields      []field `json:"fields"`
}

type tableDetails struct {
	Description string `json:"description"`
	Schema      struct {
		Fields []field `json:"fields"`
	} `json:"schema"`
	TableConstraints struct {
		PrimaryKey struct {
			Columns []string `json:"columns"`
		} `json:"primaryKey"`
		ForeignKeys []struct {
			Name             string         `json:"name"`
			ReferencedTable  tableReference `json:"referencedTable"`
			ColumnReferences []struct {
				ReferencingColumn string `json:"referencingColumn"`
				ReferencedColumn  string `json:"referencedColumn"`
			} `json:"columnReferences"`
		} `json:"foreignKeys"`
	} `json:"tableConstraints"`
}

// datasets lists the project's datasets that the account can see. BigQuery
// leaves out its own hidden ones.
func (cfg Config) datasets(ctx context.Context) ([]string, error) {
	var (
		out  []string
		page string
	)
	for {
		var answer struct {
			Datasets []struct {
				Reference struct {
					DatasetID string `json:"datasetId"`
				} `json:"datasetReference"`
			} `json:"datasets"`
			NextPageToken string `json:"nextPageToken"`
		}
		if err := cfg.read(ctx, "/datasets", pageOf(1000, page), &answer); err != nil {
			return nil, err
		}
		for _, d := range answer.Datasets {
			out = append(out, d.Reference.DatasetID)
		}
		if page = answer.NextPageToken; page == "" {
			return out, nil
		}
	}
}

// tables lists a dataset's tables, up to most, or all of them if it's zero.
func (cfg Config) tables(ctx context.Context, dataset string, most int) ([]listedTable, error) {
	var (
		out  []listedTable
		page string
	)
	size := 1000
	if most > 0 {
		size = most
	}
	for {
		var answer struct {
			Tables        []listedTable `json:"tables"`
			NextPageToken string        `json:"nextPageToken"`
		}
		if err := cfg.read(ctx, "/datasets/"+url.PathEscape(dataset)+"/tables", pageOf(size, page), &answer); err != nil {
			return nil, err
		}
		out = append(out, answer.Tables...)
		if page = answer.NextPageToken; page == "" || (most > 0 && len(out) >= most) {
			return out, nil
		}
	}
}

func pageOf(size int, token string) url.Values {
	q := url.Values{"maxResults": {strconv.Itoa(size)}}
	if token != "" {
		q.Set("pageToken", token)
	}
	return q
}

var kinds = map[string]string{
	"TABLE": "table", "SNAPSHOT": "table", "VIEW": "view", "MATERIALIZED_VIEW": "materialized_view", "EXTERNAL": "foreign_table",
}

// ReadSchema reads BigQuery's descriptions of tables. It runs no query, so it
// reads no rows and costs nothing.
func (cfg Config) ReadSchema(ctx context.Context) (*source.Schema, error) {
	datasets, err := cfg.datasets(ctx)
	if err != nil {
		return nil, cfg.explain(err)
	}
	// listed holds what to describe. A set of daily tables has one entry, for
	// its newest table.
	type entry struct {
		name  source.TableName
		table string
		kind  string
	}
	lists := make([][]entry, len(datasets))
	err = each(ctx, len(datasets), func(ctx context.Context, i int) error {
		tables, err := cfg.tables(ctx, datasets[i], 0)
		if gone(err) {
			return nil
		}
		if err != nil {
			return err
		}
		daily := dailySets(tables)
		for _, t := range tables {
			id := t.Reference.TableID
			e := entry{name: source.TableName{Schema: datasets[i], Name: id}, table: id, kind: kinds[t.Type]}
			if e.kind == "" {
				e.kind = "table"
			}
			if prefix, _, ok := splitDaily(t); ok && daily[prefix] != "" {
				if daily[prefix] != id {
					continue
				}
				e.name.Name = prefix + "*"
			}
			lists[i] = append(lists[i], e)
		}
		return nil
	})
	if err != nil {
		return nil, cfg.explain(err)
	}

	entries := slices.Concat(lists...)
	described := make([]*tableDetails, len(entries))
	err = each(ctx, len(entries), func(ctx context.Context, i int) error {
		var details tableDetails
		err := cfg.read(ctx, "/datasets/"+url.PathEscape(entries[i].name.Schema)+"/tables/"+url.PathEscape(entries[i].table), nil, &details)
		if gone(err) {
			return nil
		}
		described[i] = &details
		return err
	})
	if err != nil {
		return nil, cfg.explain(err)
	}

	schema := &source.Schema{}
	known := map[source.TableName]bool{}
	for i, e := range entries {
		if d := described[i]; d != nil {
			known[e.name] = true
			schema.Tables = append(schema.Tables, source.Table{
				TableName: e.name, Kind: e.kind, Comment: d.Description, Columns: d.columns(),
			})
		}
	}
	for i, e := range entries {
		if described[i] == nil {
			continue
		}
		for n, fk := range described[i].TableConstraints.ForeignKeys {
			target := source.TableName{Schema: fk.ReferencedTable.DatasetID, Name: fk.ReferencedTable.TableID}
			if fk.ReferencedTable.ProjectID != cfg.Project || !known[target] {
				continue
			}
			out := source.ForeignKey{Name: fk.Name, Table: e.name, Target: target}
			if out.Name == "" {
				out.Name = fmt.Sprintf("%s_fk_%d", e.name.Name, n+1)
			}
			for _, c := range fk.ColumnReferences {
				out.Columns = append(out.Columns, c.ReferencingColumn)
				out.TargetColumns = append(out.TargetColumns, c.ReferencedColumn)
			}
			schema.ForeignKeys = append(schema.ForeignKeys, out)
		}
	}
	return schema, nil
}

// gone reports whether a table or dataset went away, or was hidden from this
// account, after it was listed.
func gone(err error) bool {
	var refused *apiError
	return errors.As(err, &refused) && (refused.status == http.StatusNotFound || refused.reason == "accessDenied")
}

// each runs do for 0 up to n, several at once, and stops at the first error.
func each(ctx context.Context, n int, do func(context.Context, int) error) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	next := make(chan int)
	var wg sync.WaitGroup
	for range min(readers, n) {
		wg.Go(func() {
			for i := range next {
				if err := do(ctx, i); err != nil {
					cancel(err)
				}
			}
		})
	}
feed:
	for i := range n {
		select {
		case next <- i:
		case <-ctx.Done():
			break feed
		}
	}
	close(next)
	wg.Wait()
	return context.Cause(ctx)
}

var dailyName = regexp.MustCompile(`^(.*_)(\d{8})$`)

// splitDaily splits a table made for one day, such as events_20261201, into
// its prefix and day. Only tables can be read together with a wildcard.
func splitDaily(t listedTable) (prefix, day string, ok bool) {
	m := dailyName.FindStringSubmatch(t.Reference.TableID)
	if m == nil || t.Type != "TABLE" {
		return "", "", false
	}
	if _, err := time.Parse("20060102", m[2]); err != nil {
		return "", "", false
	}
	return m[1], m[2], true
}

// dailySets gives the newest table of each prefix with at least two days.
func dailySets(tables []listedTable) map[string]string {
	newest, count := map[string]string{}, map[string]int{}
	for _, t := range tables {
		if prefix, _, ok := splitDaily(t); ok {
			count[prefix]++
			newest[prefix] = max(newest[prefix], t.Reference.TableID)
		}
	}
	for prefix, n := range count {
		if n < 2 {
			delete(newest, prefix)
		}
	}
	return newest
}

// columns lists a table's columns, and the fields inside its records under
// their full names, such as device.category.
func (d tableDetails) columns() []source.Column {
	var out []source.Column
	var add func(prefix string, fields []field)
	add = func(prefix string, fields []field) {
		for _, f := range fields {
			c := source.Column{
				Name: prefix + f.Name, Type: f.typeName(), Nullable: f.Mode != "REQUIRED",
				Position: int32(len(out) + 1), Comment: f.Description,
			}
			if i := slices.Index(d.TableConstraints.PrimaryKey.Columns, c.Name); i >= 0 {
				position := int32(i + 1)
				c.PrimaryKeyPosition = &position
			}
			out = append(out, c)
			// A repeated record's fields can't be used without UNNEST.
			if f.isRecord() && f.Mode != "REPEATED" {
				add(c.Name+".", f.Fields)
			}
		}
	}
	add("", d.Schema.Fields)
	return out
}

func (f field) isRecord() bool { return f.Type == "RECORD" || f.Type == "STRUCT" }

// The API still uses old names for some types.
var modernTypes = map[string]string{"INTEGER": "INT64", "FLOAT": "FLOAT64", "BOOLEAN": "BOOL"}

// typeName writes a field's type as GoogleSQL does, such as ARRAY<INT64>.
func (f field) typeName() string {
	name := f.elementType()
	if f.isRecord() {
		var parts []string
		for _, inner := range f.Fields {
			parts = append(parts, inner.Name+" "+inner.typeName())
		}
		name = "STRUCT<" + strings.Join(parts, ", ") + ">"
	}
	if f.Mode == "REPEATED" {
		return "ARRAY<" + name + ">"
	}
	return name
}

func (f field) elementType() string {
	if modern := modernTypes[f.Type]; modern != "" {
		return modern
	}
	return f.Type
}
